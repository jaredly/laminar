import React from 'react';
import type { ReplDiagnostic, ReplOutcome, ReplSpan } from '../src/repl.ts';
import { parseSource } from '../src/parse.ts';
import type { ReplCellEngine } from './repl-protocol.ts';
import type { ReplCellEntry, ReplDocumentState, ReplProposal } from './repl-session.ts';
import type { Repl } from './useRepl.ts';

/** A document span names the document's line; a prompt span names its cell. */
const where = (span: ReplSpan) =>
    span.source?.kind === 'document'
        ? `line ${span.line}:${span.column}`
        : `cell ${span.cell}:${span.line}:${span.column}`;

/** Everything here is rendered as text, never as HTML. */
function Diagnostic({ diagnostic, cell }: { diagnostic: ReplDiagnostic; cell: string }) {
    const { primary } = diagnostic;
    const here = primary?.cell === cell || primary?.source?.kind === 'document';
    return (
        <div className="repl-diagnostic">
            <div>
                <span className="repl-code">{diagnostic.code}</span> {diagnostic.message}
            </div>
            {primary && (
                <div className="repl-where">
                    {here ? 'at' : 'in an earlier cell,'} {where(primary)}
                    {primary.label ? ` · ${primary.label}` : ''}
                </div>
            )}
            {diagnostic.related.map((related, index) => (
                <div className="repl-where" key={index}>
                    {related.label} · {where(related)}
                </div>
            ))}
            {diagnostic.help.map((help, index) => (
                <div className="repl-help" key={index}>
                    help: {help}
                </div>
            ))}
        </div>
    );
}

function Outcome({ outcome, cell }: { outcome: ReplOutcome; cell: string }) {
    if (outcome.kind === 'error')
        return (
            <div className="repl-result repl-error">
                {outcome.diagnostics.map((diagnostic, index) => (
                    <Diagnostic key={index} diagnostic={diagnostic} cell={cell} />
                ))}
            </div>
        );
    if (outcome.kind !== 'value') return null;
    return (
        <div className="repl-result">
            <pre className="repl-value">
                {outcome.value}
                <span className="repl-type"> : {outcome.type}</span>
            </pre>
            {outcome.truncated && <div className="repl-note">The display was shortened.</div>}
        </div>
    );
}

function CellEntry({ entry }: { entry: ReplCellEntry }) {
    const { result, origin } = entry;
    // A document's unit-valued expression shows its input only, as the CLI prints nothing for it.
    const unit =
        result?.kind === 'outcome' &&
        result.outcome.kind === 'value' &&
        result.outcome.type === '()';
    return (
        <li className={origin ? 'repl-entry repl-entry-document' : 'repl-entry'}>
            {origin && <div className="repl-origin">From document, line {origin.line}</div>}
            <pre className="repl-input">
                <span aria-hidden="true">› </span>
                {entry.text}
            </pre>
            {result?.kind === 'outcome' && !(origin && unit) && (
                <Outcome outcome={result.outcome} cell={entry.cell} />
            )}
            {result?.kind === 'stopped' && (
                <div className="repl-result repl-error">
                    {result.reason === 'timeout'
                        ? 'Stopped: the cell ran past its compute limit.'
                        : 'Stopped'}
                </div>
            )}
            {result?.kind === 'failed' && (
                <div className="repl-result repl-error">{result.message}</div>
            )}
        </li>
    );
}

const hasDocumentContent = ({ result, typeErrors }: ReplDocumentState) =>
    !!typeErrors || result?.kind === 'error' || result?.kind === 'value';

function DocumentBlock({ document }: { document: ReplDocumentState }) {
    const { result, typeErrors } = document;
    if (!hasDocumentContent(document)) return null;
    return (
        <div className="repl-document">
            {(typeErrors || result?.kind === 'error') && (
                <div className="diagnostic" role="alert">
                    {typeErrors && <pre>{typeErrors}</pre>}
                    {result?.kind === 'error' && <pre>{result.message}</pre>}
                </div>
            )}
            {result?.kind === 'value' && <pre className="repl-value">{result.value}</pre>}
        </div>
    );
}

/**
 * A reload proposal above the transcript. It is an `alertdialog` so assistive technology
 * announces it; Continue is focused, Enter activates it, and Escape cancels. A hot proposal says
 * whether continuing keeps the running program (`hot-drop`) or restarts it (`hot-full`); each
 * dropped reason is grouped under the cell whose whole fragment would be removed.
 */
export function ReloadPopover({
    proposal,
    onContinue,
    onCancel,
}: {
    proposal: ReplProposal;
    onContinue: () => void;
    onCancel: () => void;
}) {
    const confirm = React.useRef<HTMLButtonElement>(null);
    React.useEffect(() => confirm.current?.focus(), []);
    const hotFull = proposal.kind === 'hot-full';
    const hotDrop = proposal.kind === 'hot-drop';
    const disagreements = proposal.disagreements ?? [];
    return (
        <div
            className="repl-reload-popover"
            role="alertdialog"
            aria-modal="false"
            aria-labelledby="repl-reload-title"
            aria-describedby="repl-reload-description"
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    onCancel();
                } else if (event.key === 'Enter' && event.target === event.currentTarget) {
                    event.preventDefault();
                    onContinue();
                }
            }}
        >
            <h3 id="repl-reload-title">
                {hotFull
                    ? 'Restart and discard state?'
                    : hotDrop
                      ? 'Apply the new definitions?'
                      : 'Reload the document?'}
            </h3>
            <p id="repl-reload-description">
                {hotFull
                    ? 'The new definitions change the type of live state. Continuing restarts the document and discards the running program’s state; cancelling keeps the running program and its old definitions.'
                    : hotDrop
                      ? 'The program keeps running with the new definitions. These prompt cells cannot be kept with the new document.'
                      : 'These prompt declarations cannot be kept with the new document. Continuing removes their whole cells; cancelling keeps the old document and session.'}
            </p>
            {hotFull && disagreements.length > 0 && (
                <ul className="repl-reload-drops">
                    {disagreements.map((disagreement, index) => (
                        <li key={`${disagreement.kind}:${disagreement.name}:${index}`}>
                            <div className="repl-reload-cell">
                                {disagreement.kind === 'platform' && 'platform '}
                                <strong>{disagreement.name}</strong>
                            </div>
                            <dl className="repl-reload-types">
                                <dt>prev</dt>
                                <dd>{disagreement.oldType ?? '—'}</dd>
                                <dt>new</dt>
                                <dd>{disagreement.newType ?? '—'}</dd>
                            </dl>
                        </li>
                    ))}
                </ul>
            )}
            {proposal.drops.length > 0 && (
                <ul className="repl-reload-drops">
                    {proposal.drops.map((drop) => (
                        <li key={drop.cell}>
                            <div className="repl-reload-cell">
                                cell {drop.cell}: <strong>{drop.names.join(', ')}</strong>
                            </div>
                            {drop.diagnostics.map((diagnostic, index) => (
                                <Diagnostic key={index} diagnostic={diagnostic} cell={drop.cell} />
                            ))}
                        </li>
                    ))}
                </ul>
            )}
            {(proposal.cells?.length ?? 0) > 0 && (
                <ul className="repl-reload-drops">
                    {proposal.cells!.map((change, index) => (
                        <li key={`${change.kind}:${change.line}:${index}`}>
                            <div className="repl-reload-cell">
                                document cell, line {change.line}: <strong>{change.kind}</strong>
                            </div>
                            <dl className="repl-reload-types">
                                <dt>prev</dt>
                                <dd>
                                    {change.oldText ??
                                        (change.kind === 'removed' ? change.text : '—')}
                                </dd>
                                <dt>new</dt>
                                <dd>{change.kind === 'removed' ? '—' : change.text}</dd>
                            </dl>
                        </li>
                    ))}
                </ul>
            )}
            <div className="repl-reload-actions">
                <button ref={confirm} type="button" className="primary" onClick={onContinue}>
                    Continue
                </button>
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
            </div>
        </div>
    );
}

/** A wait shorter than this is the program pacing itself, such as polling for a key. */
const settleMs = 500;

/**
 * True once the program has stayed on one request long enough to be waiting on the user. A game
 * suspends for every frame, which the platform answers itself, so a frame never counts.
 */
function useLastingWait(suspension: Repl['state']['suspension']) {
    const id =
        suspension && suspension.kind !== 'frame'
            ? `${suspension.operation}:${suspension.request}`
            : undefined;
    const [settled, setSettled] = React.useState<string>();
    React.useEffect(() => {
        if (id === undefined) return;
        const timer = setTimeout(() => setSettled(id), settleMs);
        return () => clearTimeout(timer);
    }, [id]);
    return id !== undefined && settled === id;
}

/** The tolerant parser can inspect all input even when it inserts a closing delimiter at EOF. */
function isCompleteDraft(text: string) {
    const { complete, recoveries } = parseSource(text);
    return (
        complete &&
        !recoveries.some(
            (recovery) =>
                recovery.kind === 'missing' &&
                recovery.at === text.length &&
                !recoveries.some(
                    (other) =>
                        other.kind === 'skipped' && other.diagnosticId === recovery.diagnosticId,
                ),
        )
    );
}

export function ReplPanel({
    repl,
    source,
    engine,
    visible,
    platformFocus,
}: {
    repl: Repl;
    /** The editor's current source, to compare with the active document. */
    source: string;
    engine?: ReplCellEngine;
    visible: boolean;
    platformFocus?: { label: string; focus: () => void };
}) {
    const { state, draft } = repl;
    const busy = state.running;
    const waiting = useLastingWait(state.suspension);
    /**
     * A live program does not block the prompt: only an in-flight cell does, so a cell can run
     * against the running system. A pending proposal blocks new prompt work, so its versions
     * cannot change underneath it.
     */
    const promptBlocked =
        (state.hot ? state.cellBusy : busy) ||
        state.proposal !== undefined ||
        state.hostMessage !== undefined;
    const prompt = React.useRef<HTMLTextAreaElement>(null);
    const panel = React.useRef<HTMLDivElement>(null);
    const transcript = React.useRef<HTMLDivElement>(null);
    const wasBusy = React.useRef(false);
    const outOfSync =
        state.activeSource !== undefined &&
        (source !== state.activeSource || state.projectOutOfSync);

    React.useEffect(() => {
        const element = transcript.current;
        if (element) element.scrollTop = element.scrollHeight;
    }, [state.cells, visible]);

    React.useEffect(() => {
        if (transcript.current && hasDocumentContent(state.document))
            transcript.current.scrollTop = 0;
    }, [state.document, visible]);

    // Release input ownership when anything finishes, and put the prompt back in reach.
    React.useEffect(() => {
        if (visible && wasBusy.current && !busy && !state.runAutomatic) {
            const focus = document.activeElement;
            if (focus === document.body || panel.current?.contains(focus)) prompt.current?.focus();
        }
        wasBusy.current = busy;
    }, [busy, visible, state.runAutomatic]);

    const submitPrompt = () => {
        if (promptBlocked || engine === undefined) return;
        void repl.submit(engine);
    };

    return (
        <div className="repl-panel" ref={panel} data-repl-panel id="repl-panel">
            {state.hostMessage !== undefined && (
                <div className="repl-note" role="note">
                    {state.hostMessage}
                </div>
            )}
            {state.hotUnsupported !== undefined && (
                <div className="repl-note" role="note">
                    {state.hotUnsupported}
                </div>
            )}
            {outOfSync && (
                <div className="repl-stale" role="status">
                    The editor differs from the active document. A valid edit reloads the scope
                    automatically; Run loads it now.
                </div>
            )}
            <div
                className="repl-transcript"
                ref={transcript}
                tabIndex={0}
                aria-label="REPL log"
                aria-busy={busy}
            >
                <DocumentBlock document={state.document} />
                {state.omitted > 0 && (
                    <div className="repl-note repl-omitted">
                        {state.omitted} earlier {state.omitted === 1 ? 'cell was' : 'cells were'}{' '}
                        hidden to keep the log small. Accepted declarations are still in the
                        session.
                    </div>
                )}
                {state.cells.length === 0 ? (
                    <div className="empty-state">
                        Run the document to load its definitions, then use them here. On the
                        Reference interpreter, a document without main also runs its top-level
                        expressions here as cells.
                    </div>
                ) : (
                    <ol className="repl-entries">
                        {state.cells.map((entry) => (
                            <CellEntry key={entry.key} entry={entry} />
                        ))}
                    </ol>
                )}
            </div>
            {waiting && (
                <div className="repl-platform-wait" role="status">
                    Waiting for keys/input in the {platformFocus?.label ?? 'platform'} pane.
                    {platformFocus && (
                        <button type="button" onClick={platformFocus.focus}>
                            Focus platform
                        </button>
                    )}
                </div>
            )}
            <form
                className="repl-form"
                onSubmit={(event) => {
                    event.preventDefault();
                    submitPrompt();
                }}
            >
                <textarea
                    ref={prompt}
                    className="repl-textarea"
                    aria-label="REPL input"
                    aria-describedby="repl-hint"
                    rows={2}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    disabled={promptBlocked || engine === undefined}
                    value={draft}
                    onChange={(event) => repl.setDraft(event.target.value)}
                    onKeyDown={(event) => {
                        // Some browsers report the IME's final Enter with keyCode 229 only.
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                        if (
                            event.key === 'Enter' &&
                            !event.shiftKey &&
                            !event.altKey &&
                            (event.metaKey ||
                                event.ctrlKey ||
                                (draft.trim() !== '' && isCompleteDraft(draft)))
                        ) {
                            // Prompt shortcuts submit a cell, never the document.
                            event.preventDefault();
                            event.stopPropagation();
                            submitPrompt();
                        } else if (event.altKey && event.key === 'ArrowUp') {
                            event.preventDefault();
                            repl.recall(-1);
                        } else if (event.altKey && event.key === 'ArrowDown') {
                            event.preventDefault();
                            repl.recall(1);
                        }
                    }}
                />
                <div className="repl-actions">
                    <span id="repl-hint" className="repl-hint">
                        Enter or Ctrl/Cmd+Enter submits · Shift+Enter adds a line · Alt+↑/↓ recalls
                        {state.sessionChars > 0
                            ? ` · ${state.sessionChars}/${state.sessionLimit} characters retained`
                            : ''}
                    </span>
                    <button
                        type="button"
                        onClick={() => {
                            repl.reset();
                            prompt.current?.focus();
                        }}
                    >
                        Reset session
                    </button>
                    <button
                        type="submit"
                        className="primary"
                        disabled={promptBlocked || engine === undefined || draft.trim() === ''}
                    >
                        Submit
                    </button>
                </div>
            </form>
        </div>
    );
}
