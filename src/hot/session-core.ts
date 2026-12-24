/**
 * The hot session that both engines share (docs/hot-reload.md).
 *
 * The session owns the document, its cells, the status, stepping and the pending swap. What runs
 * the code is a `HotEngine`: the reference evaluator (`session.ts`) or the compiled TypeScript
 * engine (`ts-session.ts`). A host drives the running program through `advance`/`resume`; every
 * suspension and every `poll` is a safe point at which the host may check and apply a swap or
 * evaluate a cell. Nothing here imports Node or web APIs: a worker, a test or the CLI supplies
 * the document loader, the host operations and the output channel.
 */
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
    type ReplPreparedCell,
    type ReplPreparedExpression,
    type ReplReplayDrop,
} from '../repl.ts';
import type { SourceRegistry } from '../sources.ts';
import { locate } from '../diagnostics.ts';
import { matchDocumentCells, type DocumentCell } from '../document-cells.ts';
import type { SemanticType } from '../core/semantic.ts';
import type { IRUnit, IRScheme, TypedProgram } from '../typed-ir/typed-ir.ts';
import {
    definitionDisplayName,
    NominalLayouts,
    programDefinitionFingerprints,
    readableSignature,
    schemeFingerprint,
    type SchemeShape,
} from '../runtime/fingerprint.ts';
import type {
    HotCellChange,
    HotCellSwap,
    HotDisagreement,
    HotStatus,
    HotSuspension,
} from './protocol.ts';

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

/** The options that do not depend on the engine. */
export type HotSessionCoreOptions = {
    loadDocument: HotDocumentLoader;
    /**
     * A checker that sees the document as well as the ledger and the cell. The web playground
     * supplies its prompt checker; without one a cell is checked as standalone source.
     */
    makeCellChecker?: (source: string, path?: string) => ReplChecker | undefined;
    stdout?: (text: string) => void;
    limits?: Partial<ReplLimits>;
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

type HostedFingerprints = {
    platform: string;
    operations: Map<string, { fingerprint: string; scheme: IRScheme }>;
};

/** A checked document, with what a swap compares. */
export type HotDocument = {
    info: HotProgramInfo;
    source: string;
    path: string | undefined;
    platform: string | undefined;
    fingerprints: ReadonlyMap<string, string>;
    /** How its program declares nominal types. */
    layouts: NominalLayouts;
    units: ReadonlyMap<string, IRUnit>;
    hosted: HostedFingerprints | undefined;
    /** Whether the loader gave it an entry to run. */
    entry: boolean;
    cells: readonly DocumentCell[];
    /** What the REPL and document cells are checked on top of (see `HotProgramInfo`). */
    checkSource: string;
};

export type HotFailure = { ok: false; message: string };

/** A program or cell, paused before its first step or at a request. */
export type HotExecution = Generator<HostRequest, unknown, unknown>;

/** A document cell that is now running, or one that already has its outcome. */
export type HotStartedCell =
    | {
          kind: 'running';
          execution: HotExecution;
          finish: (value: unknown) => ReplOutcome;
          fault: (error: unknown) => ReplOutcome;
      }
    | { kind: 'done'; outcome: ReplOutcome };

/**
 * What runs the code of a hot session. The engine owns the loaded definitions and the tables they
 * resolve through. Its current document is the last one that `load` or `swap` accepted; without
 * one it can still run prompt cells and take a swap.
 *
 * `load` and `swap` throw when a document cannot be loaded. The session reports it.
 */
export interface HotEngine {
    /** Forget the current document and all that is loaded. */
    reset(): void;
    /**
     * Load a document's definitions after a `reset`. Gives its entry, paused, when it has one
     * and does not run its expressions as cells.
     */
    load(document: HotDocument): HotExecution | undefined;
    /**
     * Every reason the candidate's definitions cannot replace the current ones. The session adds
     * those of the host, and drops repeats. Changes nothing.
     */
    disagreements(candidate: HotDocument): HotDisagreement[];
    /**
     * Register the candidate's definitions for the running code to call, and start an empty REPL
     * table over them. When this throws, the current document stays. The definitions of the prompt
     * need no loading here: a cell registers all that its ledger declares.
     */
    swap(candidate: HotDocument): void;
    /**
     * Start a cell of the document. It is the document's own entry, so unlike a prompt cell it
     * may wait for input and has no step limit. An error in starting it is its outcome.
     */
    startDocumentCell(prepared: ReplPreparedExpression): HotStartedCell;
    /**
     * Run a prompt cell to its end. It faults if it would wait, since the program owns input, or
     * if it runs past the session's step limit.
     */
    runPromptCell(prepared: ReplPreparedExpression): ReplOutcome;
}

/** A candidate that has been checked, and what `applySwap` reports of it. */
type PendingSwap = {
    token: number;
    candidate: HotDocument;
    changed: string[];
    survivors: ReplFragment[];
    declared: ReplDeclared[];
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

/** The hosted operations' scheme fingerprints, matched against the program's imports. */
function hostedFingerprints(
    info: HotProgramInfo,
    layouts: NominalLayouts,
): HostedFingerprints | undefined {
    const platform = info.hosted?.platform ?? info.platform;
    if (!platform && !info.hosted) return undefined;
    const operations = new Map<string, { fingerprint: string; scheme: IRScheme }>();
    for (const operation of info.hosted?.operations ?? []) {
        const scheme = info.program.imports.find((entry) => entry.definition === operation.id);
        if (scheme)
            operations.set(operation.id, {
                fingerprint: schemeFingerprint(scheme, layouts),
                scheme,
            });
    }
    return { platform: platform ?? '', operations };
}

/** `Console.print` for a hosted operation's canonical identity, or its last path segment. */
function hostedDisplayName(definition: string): string {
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
const standaloneReplChecker: ReplChecker = (request) => {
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

function hotDocument(info: HotProgramInfo, source: string, path: string | undefined): HotDocument {
    const units = new Map<string, IRUnit>();
    for (const unit of info.program.units) if (unit.definition) units.set(unit.definition, unit);
    const layouts = new NominalLayouts(info.program.imports);
    return {
        info,
        source,
        path,
        platform: info.hosted?.platform ?? info.platform,
        fingerprints: programDefinitionFingerprints(info.program, layouts),
        layouts,
        units,
        hosted: hostedFingerprints(info, layouts),
        entry: info.entry ?? info.program.units.some((unit) => !unit.definition),
        cells: info.cells ?? [],
        checkSource: info.checkSource ?? source,
    };
}

/**
 * What follows the old and the new reading of a type: each nominal type it reaches whose
 * declaration changed. The type alone may read the same on both sides.
 */
export function changedDeclarations(
    type: SemanticType,
    old: NominalLayouts,
    next: NominalLayouts,
): { old: string; next: string } {
    const changed = old.changed(type, next);
    const suffix = (layouts: NominalLayouts) => {
        const declared = changed.flatMap((name) => layouts.readable(name) ?? []);
        return declared.length ? `, with ${declared.join('; ')}` : '';
    };
    return { old: suffix(old), next: suffix(next) };
}

/** A definition whose scheme or its types' declarations changed, or that the candidate lacks. */
export function definitionDisagreement(
    definition: string,
    current: HotDocument | undefined,
    candidate: HotDocument,
): HotDisagreement {
    return schemeDisagreement(
        definitionDisplayName(definition),
        current?.units.get(definition)?.signature,
        candidate.units.get(definition)?.signature,
        current?.layouts,
        candidate.layouts,
    );
}

function schemeDisagreement(
    name: string,
    old: SchemeShape | undefined,
    next: SchemeShape | undefined,
    oldLayouts: NominalLayouts | undefined,
    nextLayouts: NominalLayouts,
): HotDisagreement {
    const declared =
        old && next && oldLayouts
            ? changedDeclarations(old.type, oldLayouts, nextLayouts)
            : { old: '', next: '' };
    return {
        kind: 'definition',
        name,
        ...(old ? { oldType: readableSignature(old) + declared.old } : {}),
        ...(next ? { newType: readableSignature(next) + declared.next } : {}),
    };
}

/** Disagreements without those that would read the same as an earlier one. */
const distinct = (found: HotDisagreement[]): HotDisagreement[] => [
    ...new Map(
        found.map((one) => [JSON.stringify([one.kind, one.name, one.oldType, one.newType]), one]),
    ).values(),
];

/** A changed platform, or the hosted operations whose schemes changed or that are gone. */
function hostedDisagreements(
    current: HotDocument | undefined,
    candidate: HotDocument,
): HotDisagreement[] {
    const old = current?.hosted;
    const next = candidate.hosted;
    if (!old || !next || old.platform !== next.platform) {
        if (old?.platform === next?.platform) return [];
        return [
            {
                kind: 'platform',
                name: 'platform',
                ...(old ? { oldType: old.platform } : {}),
                ...(next ? { newType: next.platform } : {}),
            },
        ];
    }
    const found: HotDisagreement[] = [];
    for (const [id, operation] of old.operations) {
        const replacement = next.operations.get(id);
        if (replacement?.fingerprint === operation.fingerprint) continue;
        found.push(
            schemeDisagreement(
                hostedDisplayName(id),
                operation.scheme,
                replacement?.scheme,
                current!.layouts,
                candidate.layouts,
            ),
        );
    }
    return found;
}

const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

export class HotSessionCore implements HotSession {
    readonly #options: HotSessionCoreOptions;
    readonly #engine: HotEngine;
    readonly #limits: ReplLimits;

    #document: HotDocument | undefined;
    /** Whether the session has something to run: the document's entry, or its cells. */
    #entry = false;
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

    #execution: HotExecution | undefined;
    #pendingRequest: number | undefined;
    #pending: PendingSwap | undefined;
    #requestCounter = 0;
    #tokenCounter = 0;
    #status: HotStatus = { kind: 'idle', entry: false };

    constructor(options: HotSessionCoreOptions, engine: HotEngine) {
        this.#options = options;
        this.#engine = engine;
        this.#limits = { ...defaultReplLimits, ...options.limits };
    }

    get currentSource(): string | undefined {
        return this.#document?.source;
    }
    get currentPath(): string | undefined {
        return this.#document?.path;
    }
    get source(): string | undefined {
        return this.#document?.source;
    }
    get program(): TypedProgram | undefined {
        return this.#document?.info.program;
    }
    get platform(): string | undefined {
        return this.#document?.platform;
    }
    get summary(): unknown {
        return this.#document?.info.summary;
    }

    start(source: string, path?: string): { ok: true; status: HotStatus } | HotFailure {
        const loaded = this.#options.loadDocument(source, path);
        if (!loaded.ok) return { ok: false, message: loaded.message };

        this.reset();
        const document = hotDocument(loaded.info, source, path);
        this.#document = document;
        this.#entry = document.entry;
        this.#cells = document.cells;
        this.#cellSerial = document.cells.length;
        try {
            this.#execution = this.#engine.load(document);
        } catch (error) {
            this.#engine.reset();
            this.#status = this.#statusOf('failed', messageOf(error));
            return { ok: false, message: messageOf(error) };
        }
        if (document.cells.length) {
            // The cells are the document's entry; each starts when the one before it ends.
            this.#entry = true;
            this.#cellMode = true;
        }
        this.#status = this.#statusOf(this.#entry ? 'running' : 'idle');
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
        const prepared = this.#prepareCell([], { id: cell.id, text: cell.text });
        const started =
            prepared.kind === 'done' ? prepared : this.#engine.startDocumentCell(prepared);
        if (started.kind === 'done') return { kind: 'cell', cell, outcome: started.outcome };
        this.#execution = started.execution;
        this.#cellRun = {
            cell,
            finish: started.finish,
            fault: started.fault,
            superseded: false,
        };
        return undefined;
    }

    evalCell(accepted: readonly ReplFragment[], cell: ReplCell): ReplOutcome {
        const prepared = this.#prepareCell(accepted, cell);
        // A declaration-only cell has no program of its own, so its definitions are registered
        // by the next expression cell that includes the ledger.
        if (prepared.kind === 'done') return prepared.outcome;
        return this.#engine.runPromptCell(prepared);
    }

    checkSwap(
        source: string,
        path: string | undefined,
        accepted: readonly ReplFragment[],
    ): HotSwapCheck {
        const loaded = this.#options.loadDocument(source, path);
        if (!loaded.ok) return { ok: false, message: loaded.message };
        const candidate = hotDocument(loaded.info, source, path);
        const disagreements = distinct([
            ...this.#engine.disagreements(candidate),
            ...hostedDisagreements(this.#document, candidate),
        ]);

        const old = this.#document?.fingerprints ?? new Map<string, string>();
        const changed = [...new Set([...old.keys(), ...candidate.fingerprints.keys()])]
            .filter((definition) => old.get(definition) !== candidate.fingerprints.get(definition))
            .map(definitionDisplayName)
            .sort();

        const replay = this.#replayLedger(candidate, accepted);
        if (replay.kind === 'aborted') return { ok: false, message: replay.message };

        const cellPlan = this.#planCells(source, candidate.cells);
        const token = ++this.#tokenCounter;
        const { drops, survivors, declared } = replay;
        this.#pending = { token, candidate, changed, survivors, declared, cellPlan };
        return {
            ok: true,
            token,
            changed,
            drops,
            disagreements,
            survivors,
            declared,
            ...(cellPlan?.changes.length ? { cells: cellPlan.changes } : {}),
            summary: candidate.info.summary,
        };
    }

    applySwap(token: number): HotSwapApply {
        const pending = this.#pending;
        if (!pending || pending.token !== token)
            return { ok: false, message: `No checked candidate ${token} to apply` };
        this.#pending = undefined;
        const { candidate, changed, survivors, declared, cellPlan } = pending;

        // The engine registers the candidate first: if that fails, nothing here has changed.
        try {
            this.#engine.swap(candidate);
        } catch (error) {
            return { ok: false, message: messageOf(error) };
        }
        this.#document = candidate;
        this.#entry = candidate.entry;
        const cells = cellPlan ? this.#adoptCells(cellPlan, candidate.source) : undefined;

        return {
            ok: true,
            changed,
            survivors,
            declared,
            ...(cells ? { cells } : {}),
            summary: candidate.info.summary,
        };
    }

    fullReload(
        source: string,
        path: string | undefined,
        accepted: readonly ReplFragment[],
    ): HotFullReload {
        const started = this.start(source, path);
        if (!started.ok) return started;
        const replay = this.#replayLedger(this.#document!, accepted);
        if (replay.kind === 'aborted') return { ok: false, message: replay.message };
        return {
            ok: true,
            status: this.status(),
            survivors: replay.survivors,
            declared: replay.declared,
            drops: replay.drops,
            summary: this.summary,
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
        this.#engine.reset();
        this.#document = undefined;
        this.#entry = false;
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
        this.#status = { kind: 'idle', entry: false };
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
        const oldSource = this.#document?.source ?? '';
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
        const platform = this.#document?.platform;
        return {
            kind,
            ...(platform ? { platform } : {}),
            entry: this.#entry,
            ...(detail !== undefined ? { detail } : {}),
        };
    }

    #checker(source: string, path: string | undefined): ReplChecker {
        return this.#options.makeCellChecker?.(source, path) ?? standaloneReplChecker;
    }

    #prepareCell(accepted: readonly ReplFragment[], cell: ReplCell): ReplPreparedCell {
        const check = this.#checker(this.#document?.checkSource ?? '', this.#document?.path);
        return prepareReplCell(accepted, cell, { check, limits: this.#limits });
    }

    /** Check the prompt's declarations on top of a document, and say which ones survive. */
    #replayLedger(document: HotDocument, accepted: readonly ReplFragment[]) {
        const check = this.#checker(document.checkSource, document.path);
        return replayReplLedger(accepted, check, this.#limits);
    }
}
