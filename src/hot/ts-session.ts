/**
 * A hot session for the compiled TypeScript engine (docs/plans/hot-reload.md, design decision 7).
 *
 * It implements the same control surface as the reference `HotSession`, so the browser worker's
 * protocol, driver and UI drive both engines unchanged. The differences are engine-local:
 *
 * - the live document owns one runtime and one definition table; a swap registers the candidate's
 *   definitions into that table and the suspended frames resolve the new entries at their next
 *   call site;
 * - a cell runs on a fresh scheduler runtime over the live REPL table, and its declarations are
 *   compiled against a long-lived REPL runtime so a later cell can call them;
 * - agreement is conservative: every definition the current program has must still exist in the
 *   candidate with the same scheme fingerprint. The reference engine can prove liveness; the
 *   compiled engine cannot yet, so any change or removal asks for a full reload.
 *
 * Nothing here imports Node or web APIs.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import {
    defaultReplLimits,
    prepareReplCell,
    replayReplLedger,
    type ReplCell,
    type ReplChecker,
    type ReplDeclared,
    type ReplFragment,
    type ReplLimits,
    type ReplOutcome,
    type ReplReplayDrop,
} from '../repl.ts';
import type { HostRequest } from '../backends/ts/runtime.ts';
import {
    definitionDisplayName,
    programDefinitionFingerprints,
    readableSignature,
} from './fingerprint.ts';
import type { HotDisagreement, HotStatus, HotSuspension } from './protocol.ts';
import {
    hostedDisplayName,
    hostedFingerprints,
    standaloneReplChecker,
    type HostedFingerprints,
    type HotDocumentLoader,
    type HotFullReload,
    type HotProgramInfo,
    type HotSession,
    type HotStep,
    type HotSwapApply,
    type HotSwapCheck,
} from './session.ts';
import {
    createTsRuntime,
    evalHotTsCell,
    promptDefinitionKeys,
    registerHotTsProgram,
    startHotTsDocument,
    type HotTsDefinitions,
    type HotTsHost,
    type TsRuntime,
} from './ts-runtime.ts';
import type { IRUnit, TypedProgram } from '../typed-ir/typed-ir.ts';

export type TsHotSessionOptions = HotTsHost & {
    loadDocument: HotDocumentLoader;
    /** A checker that sees the document as well as the ledger and the cell. */
    makeCellChecker?: (source: string, path?: string) => ReplChecker | undefined;
    /** Host implementations of selected platform operations, by adapter symbol. */
    hostOperations: Record<string, (...args: any[]) => unknown>;
    stdout?: (text: string) => void;
    limits?: Partial<ReplLimits>;
};

type PendingSwap = {
    token: number;
    source: string;
    path?: string;
    info: HotProgramInfo;
    fingerprints: Map<string, string>;
    units: Map<string, IRUnit>;
    hosted?: HostedFingerprints;
    changed: string[];
    drops: ReplReplayDrop[];
    disagreements: HotDisagreement[];
    survivors: ReplFragment[];
    declared: ReplDeclared[];
};

const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const unitMap = (program: TypedProgram): Map<string, IRUnit> => {
    const units = new Map<string, IRUnit>();
    for (const unit of program.units) if (unit.definition) units.set(unit.definition, unit);
    return units;
};

const errorMessageOf = (outcome: ReplOutcome): string =>
    outcome.kind === 'error'
        ? outcome.diagnostics.map((diagnostic) => diagnostic.message).join('\n')
        : outcome.kind;

class CompiledTsHotSession implements HotSession {
    readonly #options: TsHotSessionOptions;
    readonly #limits: ReplLimits;

    #programDefs: HotTsDefinitions = Object.create(null);
    #replDefs: HotTsDefinitions = Object.create(this.#programDefs);
    #replRt: TsRuntime | undefined;

    #rt: TsRuntime | undefined;
    #execution: Generator<HostRequest, unknown, unknown> | undefined;
    #pendingRequest: number | undefined;

    #currentProgram: TypedProgram | undefined;
    #currentSource: string | undefined;
    #currentPath: string | undefined;
    #currentFingerprints = new Map<string, string>();
    #currentUnits = new Map<string, IRUnit>();
    #currentHosted: HostedFingerprints | undefined;
    #hostOperationsMap: ReadonlyMap<string, string> | undefined;
    #platform: string | undefined;
    #summary: unknown;
    #entry = false;

    #pending: PendingSwap | undefined;
    #requestCounter = 0;
    #tokenCounter = 0;
    #status: HotStatus = { kind: 'idle', entry: false };

    constructor(options: TsHotSessionOptions) {
        this.#options = options;
        this.#limits = { ...defaultReplLimits, ...options.limits };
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
        try {
            this.#resetState();
            this.#adopt(info, source, path);
            const started = startHotTsDocument(info.program, {
                ...this.#hostOptions(info),
                ...(this.#options.stdout ? { stdout: this.#options.stdout } : {}),
            });
            this.#rt = started.rt;
            this.#programDefs = started.defs;
            this.#replRt = this.#newReplRuntime();
            this.#replDefs = Object.create(this.#programDefs);
            this.#execution = started.execution;
            this.#status = this.#statusOf(this.#entry ? 'running' : 'idle');
            return { ok: true, status: this.status() };
        } catch (error) {
            this.#execution = undefined;
            this.#status = this.#statusOf('failed', messageOf(error));
            return { ok: false, message: messageOf(error) };
        }
    }

    advance(answer?: unknown): HotStep {
        const execution = this.#execution;
        if (!execution) return { kind: 'idle' };
        this.#pendingRequest = undefined;
        let resume = answer;
        for (;;) {
            let step: IteratorResult<HostRequest, unknown>;
            try {
                step = execution.next(resume);
            } catch (error) {
                this.#execution = undefined;
                this.#status = this.#statusOf('failed', messageOf(error));
                return { kind: 'error', message: messageOf(error), diagnostic: error };
            }
            resume = undefined;
            if (step.done) {
                this.#execution = undefined;
                this.#status = this.#statusOf('exited');
                return { kind: 'complete', value: step.value };
            }
            const request = step.value;
            if ((request as { op: string }).op === 'poll') return { kind: 'poll' };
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
        return undefined;
    }

    evalCell(accepted: readonly ReplFragment[], cell: ReplCell): ReplOutcome {
        const prepared = prepareReplCell(accepted, cell, {
            check: this.#checker(this.#currentSource ?? '', this.#currentPath),
            limits: this.#limits,
        });
        if (prepared.kind === 'done') return prepared.outcome;
        const replRt = this.#replRt;
        if (!replRt)
            return prepared.fault(
                new BackendDiagnostic('hot-ts-session', 'No REPL runtime is loaded'),
            );
        return evalHotTsCell(prepared, {
            ...this.#hostOptions(),
            replRt,
            replDefs: this.#replDefs,
            documentDefinitions: new Set(this.#currentFingerprints.keys()),
            ...(this.#options.stdout ? { stdout: this.#options.stdout } : {}),
        });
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

        const replay = replayReplLedger(accepted, this.#checker(source, path), this.#limits);
        if (replay.kind === 'aborted') return { ok: false, message: replay.message };

        const token = ++this.#tokenCounter;
        this.#pending = {
            token,
            source,
            path,
            info,
            fingerprints,
            units,
            hosted,
            changed,
            drops: replay.drops,
            disagreements,
            survivors: replay.survivors,
            declared: replay.declared,
        };
        return {
            ok: true,
            token,
            changed,
            drops: replay.drops,
            disagreements,
            survivors: replay.survivors,
            declared: replay.declared,
            summary: info.summary,
        };
    }

    applySwap(token: number): HotSwapApply {
        const pending = this.#pending;
        if (!pending || pending.token !== token)
            return { ok: false, message: `No checked candidate ${token} to apply` };
        this.#pending = undefined;
        const rt = this.#rt;
        if (!rt) return { ok: false, message: 'No running document to swap against' };

        try {
            // Register the candidate's definitions into the live table: suspended frames keep
            // their own bodies, and their next call site resolves the new entries.
            registerHotTsProgram(pending.info.program, {
                ...this.#hostOptions(pending.info),
                rt,
                defs: this.#programDefs,
            });
        } catch (error) {
            return { ok: false, message: messageOf(error) };
        }

        this.#adopt(
            pending.info,
            pending.source,
            pending.path,
            pending.fingerprints,
            pending.units,
        );
        // Rebuild the REPL table above the new program table and replay the survivors' definitions
        // in order, so a later cell resolves them at the candidate's fingerprints.
        this.#replRt = this.#newReplRuntime();
        this.#replDefs = Object.create(this.#programDefs);
        const replay = this.#replaySurvivors(pending.source, pending.path, pending.survivors);
        if (!replay.ok) return replay;

        return {
            ok: true,
            changed: pending.changed,
            survivors: pending.survivors,
            declared: pending.declared,
            summary: pending.info.summary,
        };
    }

    fullReload(
        source: string,
        path: string | undefined,
        accepted: readonly ReplFragment[],
    ): HotFullReload {
        const started = this.start(source, path);
        if (!started.ok) return started;
        const replay = replayReplLedger(accepted, this.#checker(source, path), this.#limits);
        if (replay.kind === 'aborted') return { ok: false, message: replay.message };
        const refreshed = this.#replaySurvivors(source, path, replay.survivors);
        if (!refreshed.ok) return refreshed;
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
        this.#execution = undefined;
        this.#pendingRequest = undefined;
        this.#status = this.#statusOf(this.#entry ? 'exited' : 'idle');
    }

    reset(): void {
        this.#resetState();
    }

    #hostOptions(info?: HotProgramInfo): HotTsHost {
        const hostOperationsMap =
            info?.hosted?.hostOperations ??
            this.#hostOperationsMap ??
            this.#options.hostOperationsMap;
        return {
            hostOperationsRecord: this.#options.hostOperations,
            ...(hostOperationsMap ? { hostOperationsMap } : {}),
            ...(this.#options.emitCache ? { emitCache: this.#options.emitCache } : {}),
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

    /** Adopt a checked document's contract; the runtime and table are the caller's. */
    #adopt(
        info: HotProgramInfo,
        source: string,
        path: string | undefined,
        fingerprints = programDefinitionFingerprints(info.program),
        units = unitMap(info.program),
    ): void {
        this.#currentProgram = info.program;
        this.#currentSource = source;
        this.#currentPath = path;
        this.#currentFingerprints = fingerprints;
        this.#currentUnits = units;
        this.#currentHosted = hostedFingerprints(info);
        this.#hostOperationsMap = info.hosted?.hostOperations;
        this.#platform = info.hosted?.platform ?? info.platform;
        this.#summary = info.summary;
        this.#entry = info.entry ?? info.program.units.some((unit) => !unit.definition);
    }

    /**
     * Every definition the current program has must appear in the candidate with the same scheme.
     * Unlike the reference engine, the compiled engine does not track which definitions live code
     * can still reach, so a removal is a disagreement too.
     */
    #disagreements(
        fingerprints: Map<string, string>,
        units: Map<string, IRUnit>,
        hosted: HostedFingerprints | undefined,
    ): HotDisagreement[] {
        const found: HotDisagreement[] = [];
        const add = (disagreement: HotDisagreement): void => {
            found.push(disagreement);
        };
        for (const [definition, oldFingerprint] of this.#currentFingerprints) {
            const nextFingerprint = fingerprints.get(definition);
            if (nextFingerprint === oldFingerprint) continue;
            const oldUnit = this.#currentUnits.get(definition);
            const newUnit = units.get(definition);
            add({
                kind: 'definition',
                name: definitionDisplayName(definition),
                ...(oldUnit ? { oldType: readableSignature(oldUnit.signature) } : {}),
                ...(newUnit ? { newType: readableSignature(newUnit.signature) } : {}),
            });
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

    /**
     * The long-lived runtime REPL definitions are compiled against. It needs the host too: a
     * definition that prints runs with this runtime when a later cell calls it.
     */
    #newReplRuntime(): TsRuntime {
        const rt = createTsRuntime();
        rt.setHost(this.#options.stdout ? { stdout: this.#options.stdout } : {});
        return rt;
    }

    /** Re-check survivors against the current document and register their definitions in order. */
    #replaySurvivors(
        source: string,
        path: string | undefined,
        survivors: readonly ReplFragment[],
    ): { ok: true } | { ok: false; message: string } {
        const rt = this.#replRt;
        if (!rt) return { ok: false, message: 'No REPL runtime to replay into' };
        const check = this.#options.makeCellChecker?.(source, path);
        const documentDefinitions = new Set(this.#currentFingerprints.keys());
        const prior: ReplFragment[] = [];
        for (const fragment of survivors) {
            const prepared = prepareReplCell(
                prior,
                { id: fragment.id, text: fragment.text },
                { ...(check ? { check } : {}), limits: this.#limits },
            );
            prior.push(fragment);
            if (prepared.kind === 'done') {
                // A declaration-only survivor is registered lazily by the next expression cell,
                // whose checked program contains the whole ledger.
                if (prepared.outcome.kind === 'error')
                    return { ok: false, message: errorMessageOf(prepared.outcome) };
                continue;
            }
            registerHotTsProgram(prepared.program, {
                ...this.#hostOptions(),
                rt,
                defs: this.#replDefs,
                only: promptDefinitionKeys(prepared.program, documentDefinitions),
            });
        }
        return { ok: true };
    }

    #resetState(): void {
        this.#programDefs = Object.create(null);
        this.#replDefs = Object.create(this.#programDefs);
        this.#replRt = undefined;
        this.#rt = undefined;
        this.#execution = undefined;
        this.#pendingRequest = undefined;
        this.#currentProgram = undefined;
        this.#currentSource = undefined;
        this.#currentPath = undefined;
        this.#currentFingerprints = new Map();
        this.#currentUnits = new Map();
        this.#currentHosted = undefined;
        this.#hostOperationsMap = undefined;
        this.#platform = undefined;
        this.#summary = undefined;
        this.#entry = false;
        this.#pending = undefined;
        this.#requestCounter = 0;
        this.#tokenCounter = 0;
        this.#status = { kind: 'idle', entry: false };
    }
}

/** Create a hot session for the compiled TypeScript engine. */
export function createTsHotSession(options: TsHotSessionOptions): HotSession {
    return new CompiledTsHotSession(options);
}
