/**
 * A synchronous run loop over the hot session, for the CLI's `--hot-reload` and `--repl`
 * (docs/plans/hot-reload.md, phase 3).
 *
 * Every side effect is injected: the document loader, the watched source text and version, the
 * line and key input, and the output channels. A test scripts those directly; `cli/laminar.ts`
 * supplies the terminal, the file and the default platform host. Nothing here imports Node or web
 * APIs, so the loop is equally drivable from a worker adapter.
 */
import type { ForeignOperation } from '../eval-typed.ts';
import type {
    ReplChecker,
    ReplDiagnostic,
    ReplFragment,
    ReplLimits,
    ReplOutcome,
    ReplReplayDrop,
} from '../repl.ts';
import { describeCellChanges, placeDocumentOutcome, type DocumentCell } from '../document-cells.ts';
import type { HotDisagreement, HotStatus } from './protocol.ts';
import { createHotSession } from './session.ts';
import type { HotDocumentLoader, HotSession, HotSessionCoreOptions } from './session-core.ts';
import { continuationPrompt, readReplCell } from '../repl-input.ts';

/** Where the loop gets the document and its watched file. */
export type HotCliHost = {
    loadDocument: HotDocumentLoader;
    makeCellChecker?: (source: string, path?: string) => ReplChecker | undefined;
    foreign?: ReadonlyMap<string, ForeignOperation>;
    /** Make the session for another engine than the reference evaluator, which is the default. */
    createSession?: (options: HotSessionCoreOptions) => HotSession;
    /** Current text of the watched file. Called at safe points. */
    readSource(): string;
    /** A change token (mtime or a version number); equal tokens mean no re-read. */
    sourceVersion(): number;
};

/** Terminal input, one line, one key or one frame at a time; `undefined` is end of input. */
export type HotCliInput = {
    /** One line without its newline; undefined at end of input. */
    line(): string | undefined;
    /** One key as a string; undefined at end of input. */
    key(): string | undefined;
    /**
     * The keys received during one frame of `milliseconds` (`0` waits until a key), in arrival
     * order. `undefined` is end of input. Frames are the text-game platform's clock.
     */
    frame(milliseconds: number): string[] | undefined;
};

export type HotCliOutput = { write(text: string): void; error(text: string): void };

/**
 * A REPL in another terminal, for a program that uses its own (`usesStdio` in the platform
 * manifest). Its client may leave and return while the program runs.
 */
export type HotReplLink = HotCliOutput & {
    /** The next submitted line, if one is waiting. Never blocks. */
    poll(): string | undefined;
    /** Block for the next submitted line; undefined when no client is attached. */
    line(): string | undefined;
    /** Block for the answer to a question; undefined when no client is attached. */
    ask(question: string): string | undefined;
};

export type HotCliOptions = {
    file: string;
    path?: string;
    source: string; // initial source text
    host: HotCliHost;
    input: HotCliInput;
    output: HotCliOutput;
    /**
     * Where the REPL is, when it is not in the program's terminal. `input` and `output` then
     * belong to the program alone: no `:` escape, and prompt and reload messages go to the link.
     */
    link?: HotReplLink;
    repl: boolean;
    /** Keep the prompt after the program ends, for `laminar repl`; needs `repl`. */
    stayOpen?: boolean;
    hotReload: boolean; // implied by repl
    now?: () => number;
    /** Minimum real-time gap between file checks; default 250 ms. 0 checks every safe point. */
    reloadIntervalMs?: number;
    pollEvery?: number;
    limits?: Partial<ReplLimits>;
};

/** How long a frame wait may leave a linked REPL unserved. */
const LINK_POLL_MS = 50;

/** One declared name, as a declaration-only outcome lists it. */
const renderDeclared = (declared: { name: string; type?: string }): string =>
    declared.type ? `${declared.name} : ${declared.type}` : declared.name;

/** A diagnostic as plain terminal lines: code and message, then where and any help. */
function renderDiagnostic(diagnostic: ReplDiagnostic): string {
    const lines = [`error [${diagnostic.code}]: ${diagnostic.message}`];
    const primary = diagnostic.primary;
    if (primary) {
        const where = primary.cell
            ? `cell ${primary.cell}:${primary.line}:${primary.column}`
            : primary.source
              ? `${primary.source.path}:${primary.line}:${primary.column}`
              : `line ${primary.line}:${primary.column}`;
        lines.push(`  ${where}${primary.label ? ` · ${primary.label}` : ''}`);
    }
    for (const related of diagnostic.related) {
        const where = related.cell
            ? `cell ${related.cell}:${related.line}:${related.column}`
            : related.source
              ? `${related.source.path}:${related.line}:${related.column}`
              : `line ${related.line}:${related.column}`;
        lines.push(`  ${related.label} · ${where}`);
    }
    for (const help of diagnostic.help) lines.push(`  help: ${help}`);
    return lines.join('\n');
}

/** A REPL outcome as terminal text; the empty string is a no-op cell. */
export function renderOutcome(outcome: ReplOutcome): string {
    switch (outcome.kind) {
        case 'noop':
            return '';
        case 'declared':
            return outcome.declared.map(renderDeclared).join('\n');
        case 'value':
            return `${outcome.value} : ${outcome.type}`;
        case 'error':
            return outcome.diagnostics.map(renderDiagnostic).join('\n');
    }
}

/**
 * A document cell's outcome as terminal text: values as the REPL shows them, a unit result not at
 * all (a cell that only prints would otherwise be followed by `() : ()`), and a failure placed at
 * the cell's position in the document. The empty string is a cell with nothing to show.
 */
export function renderDocumentCell(
    cell: DocumentCell,
    outcome: ReplOutcome,
    document: { id: string; path: string; text: string },
): string {
    const placed = placeDocumentOutcome(cell, outcome, document);
    if (placed.kind === 'error') return renderOutcome(placed);
    return placed.kind === 'value' && placed.type !== '()' ? renderOutcome(placed) : '';
}

/**
 * One block per disagreement: the name, then the running type (`prev`) above the candidate type
 * (`new`). Signatures contain `->` themselves, so the two sides are stacked rather than joined
 * with an arrow. A missing side prints `—`.
 */
export function renderDisagreements(disagreements: readonly HotDisagreement[]): string {
    return disagreements
        .map((disagreement) => {
            const header =
                disagreement.kind === 'platform'
                    ? `platform ${disagreement.name}`
                    : disagreement.name;
            return [
                header,
                `  prev: ${disagreement.oldType ?? '—'}`,
                `  new:  ${disagreement.newType ?? '—'}`,
            ].join('\n');
        })
        .join('\n');
}

/** One line per dropped ledger cell: `cell N: names`. */
export function formatDrops(drops: readonly ReplReplayDrop[]): string {
    return drops.map((drop) => `cell ${drop.cell}: ${drop.names.join(', ')}`).join('\n');
}

const isYes = (answer: string | undefined): boolean => {
    const text = answer?.trim().toLowerCase();
    return text === 'y' || text === 'yes';
};

/**
 * Statuses with nothing running or suspended: a reload here discards no live state. `idle` is a
 * document with no entry (or one already finished); `exited` and `failed` are a program that ended.
 */
const FINISHED_STATUSES: ReadonlySet<HotStatus['kind']> = new Set(['idle', 'exited', 'failed']);

/** A status as one short terminal line. */
function renderStatus(status: HotStatus): string {
    const where = status.platform ? ` on ${status.platform}` : '';
    const entry = status.entry ? '' : ' (no entry)';
    const detail = status.detail ? `: ${status.detail}` : '';
    return `status: ${status.kind}${where}${entry}${detail}`;
}

/**
 * Run one document with optional hot reload and REPL. Returns the process status: a numeric
 * document value, 0 otherwise, or 1 for a failed load or an uncaught runtime error.
 */
export function runHotCli(options: HotCliOptions): number {
    const hotReload = options.hotReload || options.repl;
    const write = (text: string): void => options.output.write(text);
    const { link } = options;
    /** Where the prompt and hot reload talk to the user. */
    const prompt: HotCliOutput = link ?? options.output;
    const say = (text: string): void => prompt.write(text + '\n');
    const oops = (text: string): void => prompt.error(text + '\n');
    /** How the program ended: for its own terminal too, where the program was. */
    const sayEnd = (text: string): void => {
        if (link) write(text + '\n');
        say(text);
    };
    const oopsEnd = (text: string): void => {
        if (link) options.output.error(text + '\n');
        oops(text);
    };
    const ask = (question: string): string | undefined => {
        if (link) return link.ask(question);
        write(question);
        return options.input.line();
    };
    const now = options.now ?? Date.now;
    const interval = options.reloadIntervalMs ?? 250;

    const core: HotSessionCoreOptions = {
        loadDocument: options.host.loadDocument,
        ...(options.host.makeCellChecker ? { makeCellChecker: options.host.makeCellChecker } : {}),
        stdout: write,
        ...(options.limits ? { limits: options.limits } : {}),
    };
    const session =
        options.host.createSession?.(core) ??
        createHotSession({
            ...core,
            ...(options.host.foreign ? { foreign: options.host.foreign } : {}),
            ...(options.pollEvery !== undefined ? { pollEvery: options.pollEvery } : {}),
        });

    const started = session.start(options.source, options.path);
    if (!started.ok) {
        oopsEnd(started.message);
        return 1;
    }

    /** Accepted REPL source, oldest first; a swap replaces it with its survivors. */
    const ledger: ReplFragment[] = [];
    let nextCell = 0;
    let lastVersion = options.host.sourceVersion();
    let lastCheckedAt = -Infinity;
    let keyHintShown = false;
    let frameHintShown = false;

    const submitCell = (text: string): void => {
        const outcome = session.evalCell(ledger, { id: String(nextCell++), text });
        const rendered = renderOutcome(outcome);
        if (rendered) {
            if (outcome.kind === 'error') oops(rendered);
            else say(rendered);
        }
        if (outcome.kind === 'declared') ledger.push(outcome.fragment);
        else if (outcome.kind === 'value' && outcome.fragment) ledger.push(outcome.fragment);
    };

    const reportApplied = (changed: readonly string[]): void => {
        say(
            changed.length
                ? `hot reload applied (changed: ${changed.join(', ')})`
                : 'hot reload applied',
        );
    };

    /**
     * Re-read the watched file at a safe point. Returns `restarted` when a full reload replaced
     * the running program, so a caller holding a suspension knows it is gone.
     */
    const maybeReload = (force: boolean): 'restarted' | undefined => {
        if (!hotReload) return undefined;
        const at = now();
        if (!force && at - lastCheckedAt < interval) return undefined;
        lastCheckedAt = at;
        const version = options.host.sourceVersion();
        if (version === lastVersion) return undefined;
        const text = options.host.readSource();
        // The check happened; do not re-read or re-check this text every safe point, whether the
        // candidate is applied, rejected or declined.
        lastVersion = version;
        if (text === session.currentSource) return undefined;

        const checked = session.checkSwap(text, options.path, ledger);
        if (!checked.ok) {
            oops(`reload rejected: ${checked.message}`);
            return undefined;
        }

        if (checked.disagreements.length) {
            say(renderDisagreements(checked.disagreements));
            // A finished program has no live state to discard, so the restart needs no
            // confirmation. Dropped prompt cells still ask. The restart is reported below.
            const finished = FINISHED_STATUSES.has(session.status().kind) && !checked.drops.length;
            if (!finished) {
                if (!isYes(ask('Restart and discard state? [y/N] '))) {
                    say('kept the running program and its old definitions');
                    return undefined;
                }
            }
            const reloaded = session.fullReload(text, options.path, ledger);
            if (!reloaded.ok) {
                oops(`reload rejected: ${reloaded.message}`);
                return undefined;
            }
            ledger.splice(0, ledger.length, ...reloaded.survivors);
            reportApplied(checked.changed);
            if (reloaded.drops.length) say(formatDrops(reloaded.drops));
            return 'restarted';
        }

        if (checked.drops.length) {
            say(formatDrops(checked.drops));
            if (!isYes(ask('Apply and drop these prompt cells? [y/N] '))) {
                say('kept the running program and its prompt cells');
                return undefined;
            }
        }

        const applied = session.applySwap(checked.token);
        if (!applied.ok) {
            oops(`reload rejected: ${applied.message}`);
            return undefined;
        }
        ledger.splice(0, ledger.length, ...applied.survivors);
        reportApplied(applied.changed);
        const cells = describeCellChanges(applied.cells?.changes ?? []);
        if (cells) say(`document cells: ${cells}`);
        return undefined;
    };

    const printHelp = (): void => {
        say('commands:');
        say('  :help     show this help');
        say('  :reload   re-read the source file and hot-swap it');
        say('  :status   show the session status');
        say('  :quit     exit (also :q)');
        say('A cell goes on until it is complete; a blank line submits it as it is.');
    };

    const handleCommand = (line: string): 'quit' | 'restarted' | undefined => {
        const command = line.trim();
        if (command === ':quit' || command === ':q') return 'quit';
        if (command === ':help') {
            printHelp();
            return undefined;
        }
        if (command === ':status') {
            say(renderStatus(session.status()));
            return undefined;
        }
        if (command === ':reload') {
            if (!hotReload) {
                oops('reload is not enabled');
                return undefined;
            }
            return maybeReload(true);
        }
        oops(`unknown command: ${command} (try :help)`);
        return undefined;
    };

    /** Handle every line a linked REPL has submitted. A safe point. */
    const serveLink = (): 'quit' | 'restarted' | undefined => {
        let restarted = false;
        for (let line; (line = link?.poll()) !== undefined;) {
            if (!line.trim()) continue;
            if (!line.trimStart().startsWith(':')) {
                submitCell(line);
                continue;
            }
            const command = handleCommand(line);
            if (command === 'quit') return 'quit';
            if (command === 'restarted') restarted = true;
        }
        return restarted ? 'restarted' : undefined;
    };

    /** Wait for a frame's keys in slices, serving the linked REPL between them. */
    const linkedFrame = (milliseconds: number): string[] | 'quit' | 'restarted' | undefined => {
        const deadline = milliseconds > 0 ? now() + milliseconds : Infinity;
        const keys: string[] = [];
        for (;;) {
            const command = serveLink();
            if (command) return command;
            const left = deadline - now();
            if (left <= 0) return keys;
            const more = options.input.frame(Math.min(left, LINK_POLL_MS));
            // End of input is reported again on the next frame, after the keys before it.
            if (more === undefined) return keys.length ? keys : undefined;
            keys.push(...more);
            if (keys.length && deadline === Infinity) return keys;
        }
    };

    /** Run the cells a reload queued for a document that had finished, in order. */
    const runQueuedCells = (): void => {
        if (session.status().kind !== 'running') return;
        for (let step = session.advance(); ;) {
            if (step.kind === 'cell') reportDocumentCell(step.cell, step.outcome);
            else if (step.kind === 'suspended' && step.suspension.kind === 'input') {
                const line = options.input.line();
                if (line === undefined) return;
                step = session.resume(step.request, line);
                continue;
            } else if (step.kind !== 'poll') return;
            step = session.advance();
        }
    };

    /** One cell from this terminal, over as many lines as it takes; `first` is one already read. */
    const readCell = (first?: string): string | undefined =>
        readReplCell(
            () => options.input.line(),
            () => write(continuationPrompt),
            first,
        );

    const promptLoop = (): number => {
        for (;;) {
            if (!link) write('hot> ');
            // A linked client sends whole cells.
            const line = link ? link.line() : readCell();
            if (line === undefined) return 0;
            const trimmed = line.trim();
            if (!trimmed) continue;
            if (trimmed.startsWith(':')) {
                if (handleCommand(trimmed) === 'quit') return 0;
                runQueuedCells();
                continue;
            }
            submitCell(line);
        }
    };

    /** Document cells ran, and whether any failed: the process status and the REPL's fate. */
    let ranCells = false;
    let failedCells = false;

    const reportDocumentCell = (cell: DocumentCell, outcome: ReplOutcome): void => {
        ranCells = true;
        // The file the user ran, not the virtual path the document is mounted at.
        const path = options.file;
        const shown = renderDocumentCell(cell, outcome, {
            id: path,
            path,
            text: session.currentSource ?? '',
        });
        if (outcome.kind === 'error') failedCells = true;
        if (shown) (outcome.kind === 'error' ? oops : say)(shown);
    };

    let step = session.advance();
    for (;;) {
        if (step.kind === 'cell') {
            reportDocumentCell(step.cell, step.outcome);
            step = session.advance();
            continue;
        }

        if (step.kind === 'poll') {
            maybeReload(false);
            if (serveLink() === 'quit') return 0;
            step = session.advance();
            continue;
        }

        if (step.kind === 'suspended') {
            const { request, suspension } = step;
            if (link) {
                const command = serveLink();
                if (command === 'quit') return 0;
                if (command === 'restarted') {
                    step = session.advance();
                    continue;
                }
            }
            if (suspension.kind === 'input') {
                const line = options.input.line();
                if (line === undefined) return 0;
                if (!link && line.startsWith(':')) {
                    const command = handleCommand(line);
                    if (command === 'quit') return 0;
                    if (command === 'restarted') step = session.advance();
                    // Otherwise the program is still waiting: re-handle the same suspension.
                    continue;
                }
                step = session.resume(request, line);
                continue;
            }
            if (suspension.kind === 'key') {
                if (options.repl && !link && !keyHintShown) {
                    say("[waiting for keys; ':' for the REPL]");
                    keyHintShown = true;
                }
                const key = options.input.key();
                if (key === undefined) return 0;
                if (!link && key === ':') {
                    const line = options.input.line();
                    if (line === undefined) return 0;
                    if (line.startsWith(':')) {
                        const command = handleCommand(line);
                        if (command === 'quit') return 0;
                        if (command === 'restarted') step = session.advance();
                    } else {
                        submitCell(readCell(line)!);
                    }
                    // A command or cell is a safe point; the program still waits.
                    continue;
                }
                step = session.resume(request, key);
                continue;
            }
            if (suspension.kind === 'frame') {
                // A frame suspension is the text-game platform's clock: the host owns the timer
                // and answers with the keys received in the window (or none). `fps = 0` waits for
                // a key, so a REPL's `:` affordance works there; with `fps > 0` a game owns the
                // terminal and the prompt is effectively unavailable (docs/hot-reload.md).
                if (options.repl && !link && !frameHintShown) {
                    say("[frames are running; ':' at a frame boundary for the REPL]");
                    frameHintShown = true;
                }
                const payload = suspension.payload as { milliseconds?: unknown } | undefined;
                const milliseconds =
                    typeof payload?.milliseconds === 'number' ? payload.milliseconds : 0;
                const keys = link ? linkedFrame(milliseconds) : options.input.frame(milliseconds);
                if (keys === undefined || keys === 'quit') return 0;
                if (keys === 'restarted') {
                    step = session.advance();
                    continue;
                }
                if (options.repl && !link && keys[0] === ':') {
                    const line = options.input.line();
                    if (line === undefined) return 0;
                    if (line.startsWith(':')) {
                        const command = handleCommand(line);
                        if (command === 'quit') return 0;
                        if (command === 'restarted') step = session.advance();
                    } else {
                        submitCell(readCell(line)!);
                    }
                    // A command or cell is a safe point; wait for the next frame.
                    continue;
                }
                step = session.resume(request, keys);
                continue;
            }
            // The CLI has no host for a platform suspension; answer it as a checked I/O error so
            // a declared error arm can observe it instead of the program hanging.
            say(`unsupported host request: ${suspension.kind}`);
            step = session.resume(request, {
                kind: 'host-error',
                message: `no CLI host for ${suspension.kind}`,
            });
            continue;
        }

        if (step.kind === 'complete') {
            // A document of cells ends when its last cell does; a REPL session carries on.
            if (ranCells) return options.repl ? promptLoop() : failedCells ? 1 : 0;
            const value = step.value;
            const status =
                typeof value === 'number' || typeof value === 'bigint' ? Number(value) : NaN;
            if (Number.isFinite(status)) {
                sayEnd(`exit status ${status}`);
                return options.stayOpen ? promptLoop() || status : status;
            }
            return options.stayOpen ? promptLoop() : 0;
        }

        if (step.kind === 'error') {
            oopsEnd(`runtime error: ${step.message}`);
            return options.stayOpen ? promptLoop() || 1 : 1;
        }

        // No entry to run: the REPL is the whole session in repl mode.
        return options.repl ? promptLoop() : 0;
    }
}
