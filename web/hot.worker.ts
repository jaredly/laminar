import { remapCompileError } from '../src/source-origin.ts';
import type { ProjectOverlay } from '../src/project-files.ts';
// A persistent reference-engine worker for hot reload (docs/plans/hot-reload.md, phase 4a).
// One worker owns a running document, its platform host and a hot session. A `load` replaces the
// session; `eval`, `swap-check`, `swap-apply` and `reply` operate on the live one. The worker
// never terminates itself: the client releases it.
import './bundled-platform-files.ts';
import { CompileError } from '../src/frontend.ts';
import { createHotSession } from '../src/hot/session.ts';
import type {
    HotDocumentLoader,
    HotProgramInfo,
    HotSession,
    HotStep,
} from '../src/hot/session-core.ts';
import { createTsHotSession } from '../src/hot/ts-session.ts';
import { locate } from '../src/diagnostics.ts';
import { placeDocumentOutcome, splitDocumentCells } from '../src/document-cells.ts';
import { tsValueToReplValue } from '../src/backends/ts/repl-value.ts';
import type {
    HotDocumentSummary,
    HotEvent,
    HotEvalRequest,
    HotLoadRequest,
    HotProgramOutcome,
    HotReplyRequest,
    HotRequest,
    HotSwapApplyRequest,
    HotSwapCheckRequest,
} from '../src/hot/protocol.ts';
import { formatReplValue, type ReplHosted, type ReplOutcome } from '../src/repl.ts';
import { createBrowserHostAdapter } from '../src/browser-host-adapter.ts';
import {
    browserPlatform,
    defaultPlatformId,
    noBrowserHostMessage,
    type BrowserPlatformRun,
} from './browser-platforms.ts';
import { playgroundMainPath } from './bundled-platforms.ts';
import { restoreChecked, type CheckedRun, type RunnableCheck } from './checked-run.ts';
import { compilerBuildVersion } from './build-version.ts';
import { openItemTiers, pageItemDatabase, prepareTiers, scopeOf } from './item-tiers.ts';
import {
    checkPlaygroundSource,
    playgroundDocumentSummary,
    playgroundItemCache,
    playgroundSession,
    playgroundPromptChecker,
    type PlaygroundDocumentSummary,
} from './platform.ts';

/** Largest output message. A bigger write is split, so one message can never be unbounded. */
const outputChunkChars = 16 * 1024;

const send = (message: HotEvent) => self.postMessage(message);

const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

function fail(request: number | undefined, message: string): void {
    // What the program printed before it failed still belongs on the console.
    flushOutput();
    send({ kind: 'failed', ...(request !== undefined ? { request } : {}), message });
}

/** Structured-cloneable snapshots arrive as a Map; anything else has no entry to read. */
const snapshotFor = (snapshots: unknown, platform: string): unknown =>
    snapshots instanceof Map ? snapshots.get(platform) : undefined;

/** The session's opaque summary, narrowed for the protocol's document field. */
const documentOf = (summary: unknown): HotDocumentSummary | undefined =>
    summary === undefined ? undefined : (summary as HotDocumentSummary);

/** A spreadable `document` field, omitted when the loader supplied no summary. */
const documentField = (summary: unknown): { document?: HotDocumentSummary } => {
    const document = documentOf(summary);
    return document !== undefined ? { document } : {};
};

type Loaded = { ok: true; info: HotProgramInfo } | { ok: false; message: string };

type Precheck = {
    pure: boolean;
    source: string;
    path: string | undefined;
    overlay?: ProjectOverlay;
    /** A cheap content key for the load arguments, so a check built with them is never reused. */
    argsKey: string | undefined;
    outcome: Loaded;
    /** The checked platform the document links, with the signatures its host adapter reads. */
    hosted: ReplHosted | undefined;
    /** Deferred type errors the check accepted, rendered. */
    typeErrors: string;
    /** Whether the checker treated the document as a platform application. */
    platform: boolean;
};

/**
 * This worker's own item cache starts empty, and the load below adopts the checker's program
 * without checking it, so the first swap would check the whole document cold. The persistent
 * tier (IndexedDB, which the checker worker writes what it checked into) is fetched at load so
 * that the swap finds the unchanged items instead. Only reads matter here, but what this worker
 * checks is written back as well. Nothing depends on it: no database is no tier.
 */
const database = compilerBuildVersion === '' ? undefined : pageItemDatabase();
const tiers = database
    ? openItemTiers(playgroundItemCache, { version: compilerBuildVersion, database })
    : undefined;

let precheck: Precheck | undefined;
let session: HotSession | undefined;
let host: BrowserPlatformRun | undefined;
let hostPlatform: string | undefined;
let info: HotProgramInfo | undefined;
let platformDocument = false;
let typeErrors = '';
/** A sentinel that never matches, so arguments with no cheap key are never served from a cache. */
let uncachedArgs = 0;

/**
 * A content-based key for a load's arguments. Image-draw's are a small `Uint8Array`; never key by
 * object identity, since each reload may post a fresh copy of the same bytes.
 */
function argsKeyOf(args: unknown): string | undefined {
    if (args === undefined) return undefined;
    if (args instanceof Uint8Array) return `u8:${args.length}:${Array.from(args).join(',')}`;
    try {
        const json = JSON.stringify(args);
        return json === undefined ? `uncached:${++uncachedArgs}` : `json:${json}`;
    } catch {
        return `uncached:${++uncachedArgs}`;
    }
}

/** The load request that started the running document. */
let documentRequest: number | undefined;
/** Bumped on every load, stop and reset so a scheduled pump becomes stale. */
let generation = 0;
let pumpTimer: ReturnType<typeof setTimeout> | undefined;
let pumpScheduled = false;
/** Output produced but not yet posted as a message. */
let buffered = '';
/** The cell whose expression is running, so its output is attributed to it. */
let currentCell: string | undefined;
/** The suspension request waiting for a reply, if any. */
let awaiting: number | undefined;
/** The engine running the current document, so its final value is decoded the same way. */
let engine: 'reference' | 'ts' = 'reference';

/** The document's diagnostics, rendered the way the playground renders them. */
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

/** What the session needs of a clean check, from a check made here or one the checker made. */
function programInfo(checked: RunnableCheck, summary: PlaygroundDocumentSummary): HotProgramInfo {
    const selected = checked.hosted?.platform ?? defaultPlatformId;
    const entry = checked.program.units.some((unit) => !unit.definition);
    return {
        program: checked.program,
        sources: checked.sources,
        platform: selected,
        ...(checked.hosted
            ? {
                  hosted: {
                      platform: selected,
                      operations: checked.hosted.operations,
                      hostOperations: checked.hosted.hostOperations,
                  },
              }
            : {}),
        entry: entry || (checked.cells?.length ?? 0) > 0,
        summary,
        ...(checked.cells?.length
            ? { cells: checked.cells, checkSource: checked.checkSource }
            : {}),
    };
}

/**
 * Take a check the checker already made for this (source, path, mode, arguments), as `checkProgram`'s
 * cached answer. The session's loader asks for the same inputs, so nothing is checked again. The
 * checker's check was strict, so it has no deferred type errors to report.
 */
function adoptChecked(
    source: string,
    path: string | undefined,
    args: unknown,
    run: CheckedRun,
    pure = false,
    overlay?: ProjectOverlay,
): void {
    const checked = restoreChecked(run);
    precheck = {
        pure,
        source,
        path,
        overlay,
        argsKey: argsKeyOf(args),
        outcome: { ok: true, info: programInfo(checked, run.summary) },
        hosted: checked.hosted,
        typeErrors: '',
        platform: checked.platform,
    };
}

/**
 * Check a document into a hot program, caching the last (source, path, mode, arguments) so a load and
 * its session start check once. The arguments reach the platform's entry call, so they are part
 * of the cache key.
 */
function checkProgram(
    source: string,
    path: string | undefined,
    args?: unknown,
    pure = false,
    overlay?: ProjectOverlay,
): Precheck {
    const argsKey = argsKeyOf(args);
    if (
        precheck &&
        precheck.source === source &&
        precheck.pure === pure &&
        precheck.path === path &&
        precheck.overlay === overlay &&
        precheck.argsKey === argsKey
    )
        return precheck;
    let captured = '';
    let platform = false;
    let hosted: ReplHosted | undefined;
    let outcome: Loaded;
    try {
        const checked = checkPlaygroundSource(
            source,
            {
                typeErrors: 'defer',
                path,
                overlay,
                args,
                // Both engines run a document's expressions as REPL cells.
                cells: true,
                pure,
                onTypeErrors: (errors: CompileError) => {
                    captured = errors.render();
                },
            },
            true,
        );
        platform = checked.platform;
        hosted = checked.hosted;
        if (checked.diagnostics.length) {
            outcome = { ok: false, message: renderDiagnostics(source, checked) };
        } else {
            outcome = {
                ok: true,
                info: programInfo(checked, playgroundDocumentSummary(source, checked)),
            };
        }
    } catch (error) {
        outcome = {
            ok: false,
            message:
                error instanceof CompileError
                    ? remapCompileError(error).render()
                    : messageOf(error),
        };
    }
    precheck = {
        pure,
        source,
        path,
        overlay,
        argsKey,
        outcome,
        hosted,
        typeErrors: captured,
        platform,
    };
    return precheck;
}

/** Post output in bounded chunks, keeping any remainder for the next write or a flush. */
function emit(text: string): void {
    buffered += text;
    while (buffered.length >= outputChunkChars) {
        send({
            kind: 'output',
            text: buffered.slice(0, outputChunkChars),
            ...(currentCell !== undefined ? { cell: currentCell } : {}),
        });
        buffered = buffered.slice(outputChunkChars);
    }
}

function flushOutput(): void {
    if (!buffered) return;
    send({
        kind: 'output',
        text: buffered,
        ...(currentCell !== undefined ? { cell: currentCell } : {}),
    });
    buffered = '';
}

function stopPump(): void {
    if (pumpTimer !== undefined) clearTimeout(pumpTimer);
    pumpTimer = undefined;
    pumpScheduled = false;
}

/** Yield to pending messages between evaluator safe points. At most one timer is scheduled. */
function schedulePump(gen: number): void {
    if (pumpScheduled) return;
    pumpScheduled = true;
    pumpTimer = setTimeout(() => {
        pumpTimer = undefined;
        pumpScheduled = false;
        pump(gen);
    }, 0);
}

function pump(gen: number): void {
    if (gen !== generation || !session) return;
    let step: HotStep;
    try {
        step = session.advance();
    } catch (error) {
        fail(documentRequest, messageOf(error));
        return;
    }
    handleStep(step, gen);
}

function handleStep(step: HotStep, gen: number): void {
    if (gen !== generation || !session) return;
    switch (step.kind) {
        case 'poll':
            schedulePump(gen);
            return;
        case 'suspended':
            awaiting = step.request;
            flushOutput();
            send({ kind: 'suspended', request: step.request, suspension: step.suspension });
            return;
        case 'complete':
            completeDocument(step.value);
            return;
        case 'cell': {
            // Flush first so the cell's own output precedes its transcript entry.
            flushOutput();
            const path = session.currentPath ?? playgroundMainPath;
            const text = session.currentSource ?? '';
            send({
                kind: 'document-cell',
                cell: {
                    id: step.cell.id,
                    text: step.cell.text,
                    line: locate(text, step.cell.span.start).line,
                },
                outcome: placeDocumentOutcome(step.cell, step.outcome, { id: path, path, text }),
            });
            schedulePump(gen);
            return;
        }
        case 'error':
            fail(documentRequest, step.message);
            return;
        case 'idle':
            send({ kind: 'status', status: session.status() });
            return;
    }
}

/** The document's entry ended: report its outcome, then its exit status when it has one. */
function completeDocument(value: unknown): void {
    awaiting = undefined;
    try {
        host?.finishDocument?.(value, platformDocument);
    } catch (error) {
        fail(documentRequest, messageOf(error));
        return;
    }
    const type = info?.program.units.findLast((unit) => !unit.definition)?.signature.type;
    // The compiled engine returns its own runtime values; decode the same way the REPL does.
    // A document that ran its expressions as cells ends with no value at all.
    let shown = value;
    if (engine === 'ts' && type && value !== undefined) {
        try {
            shown = tsValueToReplValue(value, type, info?.program.imports ?? []);
        } catch (error) {
            fail(documentRequest, messageOf(error));
            return;
        }
    }
    const result: HotProgramOutcome =
        value === null || value === undefined
            ? { kind: 'unit' }
            : platformDocument
              ? { kind: 'platform' }
              : { kind: 'value', value: formatReplValue(shown, type).text };
    flushOutput();
    send({
        kind: 'document-complete',
        request: documentRequest ?? 0,
        result,
        platform: platformDocument,
        typeErrors,
    });
    const status = Number(value);
    if (Number.isFinite(status)) send({ kind: 'exit', status });
}

function handleLoad(request: HotLoadRequest): void {
    const requested = request.engine ?? 'reference';
    if (requested !== 'reference' && requested !== 'ts') {
        fail(request.request, `hot reload is not supported on ${requested} in this landing`);
        return;
    }
    // A load replaces any previous session; the bumped generation retires its pump timer.
    stopPump();
    generation++;
    const gen = generation;
    session = undefined;
    host = undefined;
    hostPlatform = undefined;
    info = undefined;
    platformDocument = false;
    typeErrors = '';
    buffered = '';
    currentCell = undefined;
    awaiting = undefined;
    documentRequest = request.request;
    engine = requested;
    activeOverlay = request.overlay;
    swapOverlay = undefined;

    // A checker's check folds the expressions into the platform entry; a document that runs them
    // as cells is checked here instead, in the shape the session runs.
    if (request.checked !== undefined) {
        // A document checked here rather than adopted still reads and writes the same tiers.
        if (!splitDocumentCells(request.source))
            adoptChecked(
                request.source,
                request.path,
                request.args,
                request.checked as CheckedRun,
                request.pure,
                request.overlay,
            );
        // In the background: a swap that comes before it arrives just checks more.
        void tiers?.then((opened) =>
            prepareTiers(opened, scopeOf('inspect', request.path), undefined),
        );
    }
    const checked = checkProgram(
        request.source,
        request.path,
        request.args,
        request.pure,
        request.overlay,
    );
    typeErrors = checked.typeErrors;
    platformDocument = checked.platform;
    if (!checked.outcome.ok) {
        fail(request.request, checked.outcome.message);
        return;
    }
    const loaded = checked.outcome.info;
    info = loaded;
    const selected = loaded.hosted?.platform ?? loaded.platform ?? defaultPlatformId;

    const hostInfo = browserPlatform(selected);
    if (!hostInfo) {
        fail(request.request, noBrowserHostMessage(selected));
        return;
    }
    if (hostInfo.engines && !hostInfo.engines.includes(requested)) {
        fail(request.request, `The \`${selected}\` platform cannot run on ${requested}.`);
        return;
    }

    try {
        // One host per platform per worker: a full reload of the same document keeps its files.
        if (!host || hostPlatform !== selected) {
            host = hostInfo.createHost({
                operations: loaded.hosted?.operations ?? [],
                snapshot: snapshotFor(request.snapshots, selected),
                args: request.args,
                stdout: emit,
                emit(event) {
                    flushOutput();
                    send({ kind: 'platform', event });
                },
                suspend: (kind, payload) => ({ op: 'platform', kind, payload }),
            });
            hostPlatform = selected;
        }
        send({ kind: 'platform-selected', platform: selected });
        // Every later check in this session is the same document with the same view input, so
        // the session's loader keeps the load request's arguments.
        const loadDocument: HotDocumentLoader = (source, path) =>
            checkProgram(source, path, request.args, request.pure, activeOverlay).outcome;
        const makeCellChecker = (source: string, path?: string) =>
            playgroundPromptChecker(source, {
                typeErrors: 'defer',
                path,
                pure: request.pure,
                overlay: activeOverlay,
            });
        // Both engines expose the same control surface; only the implementation differs.
        // A load starts a new session, so its adapter binds the operations to this document's checked
        // signatures and program (`Int` representation and nominals), for both engines.
        const adapter = createBrowserHostAdapter(host.operations ?? {}, {
            hosted: checked.hosted,
            program: loaded.program,
        });
        session =
            requested === 'ts'
                ? createTsHotSession({
                      loadDocument,
                      makeCellChecker,
                      hostOperations: adapter.hostOperations,
                      ...(loaded.hosted?.hostOperations
                          ? { hostOperationsMap: loaded.hosted.hostOperations }
                          : {}),
                      stdout: emit,
                      emitCache: playgroundSession.emit,
                      optimizationMemo: playgroundSession.optimization,
                  })
                : createHotSession({
                      loadDocument,
                      makeCellChecker,
                      foreign: adapter.foreign,
                      stdout: emit,
                      pollEvery: 1_000,
                  });
        if (request.full) {
            const reloaded = session.fullReload(
                request.source,
                request.path,
                request.accepted ?? [],
            );
            if (!reloaded.ok) {
                session = undefined;
                fail(request.request, reloaded.message);
                return;
            }
            send({
                kind: 'ready',
                request: request.request,
                ...(reloaded.status.platform !== undefined
                    ? { platform: reloaded.status.platform }
                    : {}),
                entry: reloaded.status.entry,
                status: reloaded.status,
                ...documentField(info.summary),
            });
            send({
                kind: 'reloaded',
                request: request.request,
                survivors: reloaded.survivors,
                declared: reloaded.declared,
                drops: reloaded.drops,
                ...documentField(reloaded.summary),
            });
            if (reloaded.status.kind === 'running') pump(gen);
            return;
        }
        const started = session.start(request.source, request.path);
        if (!started.ok) {
            session = undefined;
            fail(request.request, started.message);
            return;
        }
        send({
            kind: 'ready',
            request: request.request,
            ...(started.status.platform !== undefined ? { platform: started.status.platform } : {}),
            entry: started.status.entry,
            status: started.status,
            ...documentField(info.summary),
        });
        if (started.status.kind === 'running') pump(gen);
    } catch (error) {
        session = undefined;
        fail(request.request, messageOf(error));
    }
}

/** One reply is accepted per suspension; duplicates and late replies change nothing. */
function handleReply(message: HotReplyRequest): void {
    if (!session || awaiting !== message.request) return;
    awaiting = undefined;
    let step: HotStep;
    try {
        step = session.resume(message.request, message.value);
    } catch (error) {
        fail(documentRequest, messageOf(error));
        return;
    }
    handleStep(step, generation);
}

function handleEval(message: HotEvalRequest): void {
    if (!session) {
        fail(message.request, 'No running document to evaluate against');
        return;
    }
    currentCell = message.cell.id;
    let outcome: ReplOutcome;
    try {
        outcome = session.evalCell(message.accepted, message.cell);
    } catch (error) {
        flushOutput();
        currentCell = undefined;
        fail(message.request, messageOf(error));
        return;
    }
    flushOutput();
    currentCell = undefined;
    send({
        kind: 'cell-complete',
        request: message.request,
        cell: message.cell.id,
        outcome,
    });
}

let activeOverlay: ProjectOverlay | undefined;
let swapOverlay: { token: number; overlay?: ProjectOverlay } | undefined;

function handleSwapCheck(message: HotSwapCheckRequest): void {
    if (!session) {
        send({
            kind: 'swap-rejected',
            request: message.request,
            message: 'No running document to check a swap against',
        });
        return;
    }
    let check;
    const previous = activeOverlay;
    activeOverlay = message.overlay;
    try {
        check = session.checkSwap(message.source, message.path, message.accepted);
    } catch (error) {
        fail(message.request, messageOf(error));
        return;
    } finally {
        activeOverlay = previous;
    }
    if (!check.ok) {
        send({ kind: 'swap-rejected', request: message.request, message: check.message });
        return;
    }
    swapOverlay = { token: check.token, overlay: message.overlay };
    send({
        kind: 'swap-checked',
        request: message.request,
        token: check.token,
        changed: check.changed,
        drops: check.drops,
        disagreements: check.disagreements,
        survivors: check.survivors,
        declared: check.declared,
        ...(check.cells ? { cells: check.cells } : {}),
        ...documentField(check.summary),
    });
}

function handleSwapApply(message: HotSwapApplyRequest): void {
    if (!session) {
        fail(message.request, 'No running document to apply a swap to');
        return;
    }
    let applied;
    const previous = activeOverlay;
    if (swapOverlay?.token === message.token) activeOverlay = swapOverlay.overlay;
    try {
        applied = session.applySwap(message.token);
    } catch (error) {
        activeOverlay = previous;
        fail(message.request, messageOf(error));
        return;
    }
    if (!applied.ok) {
        activeOverlay = previous;
        fail(message.request, applied.message);
        return;
    }
    swapOverlay = undefined;
    send({
        kind: 'swapped',
        request: message.request,
        token: message.token,
        changed: applied.changed,
        survivors: applied.survivors,
        declared: applied.declared,
        ...(applied.cells ? { cells: applied.cells } : {}),
        ...documentField(applied.summary),
    });
    // A document that had finished runs its new cells; the pump is idle until it is asked.
    if (applied.cells?.resumed) schedulePump(generation);
}

function handleStop(): void {
    stopPump();
    generation++;
    awaiting = undefined;
    currentCell = undefined;
    session?.stop();
    flushOutput();
    send({ kind: 'exit' });
}

function handleReset(): void {
    stopPump();
    generation++;
    session = undefined;
    host = undefined;
    hostPlatform = undefined;
    info = undefined;
    platformDocument = false;
    typeErrors = '';
    buffered = '';
    currentCell = undefined;
    awaiting = undefined;
    documentRequest = undefined;
    precheck = undefined;
    activeOverlay = undefined;
    swapOverlay = undefined;
    engine = 'reference';
    send({ kind: 'status', status: { kind: 'idle', entry: false } });
}

self.onmessage = (event: MessageEvent<HotRequest>) => {
    const message = event.data;
    switch (message.kind) {
        case 'load':
            handleLoad(message);
            return;
        case 'reply':
            handleReply(message);
            return;
        case 'eval':
            handleEval(message);
            return;
        case 'swap-check':
            handleSwapCheck(message);
            return;
        case 'swap-apply':
            handleSwapApply(message);
            return;
        case 'stop':
            handleStop();
            return;
        case 'reset':
            handleReset();
            return;
        case 'status':
            send({
                kind: 'status',
                status: session?.status() ?? { kind: 'idle', entry: false },
            });
            return;
    }
};
