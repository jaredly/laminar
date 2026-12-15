import { Tabs } from './Tabs.tsx';
import React from 'react';
import type { ReplDeclared, ReplDiagnostic, ReplOutcome, ReplSpan } from '../src/repl.ts';
import type { ReplCellEngine } from './repl-protocol.ts';
import type {
    ReplCellEntry,
    ReplDocumentEntry,
    ReplDocumentResult,
    ReplEntry,
    ReplProposal,
    ReplScope,
} from './repl-session.ts';
import type { Repl } from './useRepl.ts';

const kindLabel = { function: 'fn', constant: 'const', type: 'type', entry: 'expr' } as const;

const where = (span: ReplSpan) => `cell ${span.cell}:${span.line}:${span.column}`;

/** Everything here is rendered as text, never as HTML. */
function Diagnostic({ diagnostic, cell }: { diagnostic: ReplDiagnostic; cell: string }) {
    const { primary } = diagnostic;
    return (
        <div className="repl-diagnostic">
            <div>
                <span className="repl-code">{diagnostic.code}</span> {diagnostic.message}
            </div>
            {primary && (
                <div className="repl-where">
                    {primary.cell === cell ? 'at' : 'in an earlier cell,'} {where(primary)}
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

const phaseLabel: Record<string, string> = {
    limit: 'Limit reached',
    parse: 'Syntax error',
    unsupported: 'Not supported in the REPL',
    check: 'Type error',
    runtime: 'Runtime error',
    internal: 'Internal error',
};

function Outcome({ outcome, cell }: { outcome: ReplOutcome; cell: string }) {
    if (outcome.kind === 'noop') return <div className="repl-note">Nothing to run.</div>;
    if (outcome.kind === 'error')
        return (
            <div className="repl-result repl-error">
                <div className="repl-label">{phaseLabel[outcome.phase] ?? 'Error'}</div>
                {outcome.diagnostics.map((diagnostic, index) => (
                    <Diagnostic key={index} diagnostic={diagnostic} cell={cell} />
                ))}
            </div>
        );
    const declared = outcome.declared.length > 0 && (
        <ul className="repl-declared" aria-label="Added to the session">
            {outcome.declared.map((item) => (
                <li key={`${item.kind}:${item.name}`}>
                    <span className="repl-kind">{kindLabel[item.kind]}</span> {item.name}
                    {item.type ? <span className="repl-type"> : {item.type}</span> : null}
                </li>
            ))}
        </ul>
    );
    if (outcome.kind === 'declared')
        return (
            <div className="repl-result">
                <div className="repl-label">Added to the session</div>
                {declared}
            </div>
        );
    return (
        <div className="repl-result">
            <div className="repl-label">Value</div>
            <pre className="repl-value">
                {outcome.value}
                <span className="repl-type"> : {outcome.type}</span>
            </pre>
            {outcome.truncated && <div className="repl-note">The display was shortened.</div>}
            {declared}
        </div>
    );
}

function CellEntry({
    entry,
    onRecall,
}: {
    entry: ReplCellEntry;
    onRecall: (text: string) => void;
}) {
    const { result } = entry;
    return (
        <li className="repl-entry">
            <div className="repl-entry-head">
                <span className="repl-prompt">cell {entry.cell}</span>
                <button
                    className="repl-recall"
                    onClick={() => onRecall(entry.text)}
                    aria-label={`Recall cell ${entry.cell} into the prompt`}
                >
                    Recall
                </button>
            </div>
            <pre className="repl-input">{entry.text}</pre>
            {!result ? (
                <div className="repl-note">Running…</div>
            ) : result.kind === 'outcome' ? (
                <Outcome outcome={result.outcome} cell={entry.cell} />
            ) : result.kind === 'stopped' ? (
                <div className="repl-result repl-error">
                    <div className="repl-label">Stopped</div>
                    {result.reason === 'timeout'
                        ? 'The cell ran past its compute limit and its worker was terminated.'
                        : 'The cell was stopped and its worker was terminated.'}{' '}
                    The session is unchanged.
                </div>
            ) : (
                <div className="repl-result repl-error">
                    <div className="repl-label">Failed</div>
                    {result.message}
                </div>
            )}
            {entry.removed?.length ? (
                <div className="repl-result repl-error" role="status">
                    <div className="repl-label">Removed by reload</div>
                    {entry.removed.join(', ')} {entry.removed.length === 1 ? 'was' : 'were'} removed
                    because the reloaded document no longer supports{' '}
                    {entry.removed.length === 1 ? 'it' : 'them'}.
                </div>
            ) : null}
        </li>
    );
}

function DocumentResultView({ result }: { result: ReplDocumentResult }) {
    switch (result.kind) {
        case 'scope':
            return (
                <div className="repl-note">
                    Declarations only — the scope was updated, and nothing ran.
                </div>
            );
        case 'done':
            return (
                <div className="repl-result">
                    <div className="repl-label">Finished</div>
                    {result.result ? (
                        <pre className="repl-value">{result.result}</pre>
                    ) : (
                        <div className="repl-note">No output value.</div>
                    )}
                    {result.typeErrors && (
                        <pre className="repl-diagnostic" role="alert">
                            {result.typeErrors}
                        </pre>
                    )}
                </div>
            );
        case 'rejected':
            return (
                <div className="repl-result repl-error">
                    <div className="repl-label">Not loaded</div>
                    <pre className="repl-diagnostic">{result.message}</pre>
                </div>
            );
        case 'stopped':
            return (
                <div className="repl-result repl-error">
                    <div className="repl-label">Stopped</div>
                    {result.reason === 'timeout'
                        ? 'The run passed its compute limit and was stopped.'
                        : 'The run was stopped.'}{' '}
                    The checked scope is unchanged.
                </div>
            );
        case 'failed':
            return (
                <div className="repl-result repl-error">
                    <div className="repl-label">Failed</div>
                    {result.message}
                </div>
            );
        case 'outcome':
            return <Outcome outcome={result.outcome} cell="document" />;
    }
}

function DocumentEntry({ entry }: { entry: ReplDocumentEntry }) {
    return (
        <li className="repl-entry repl-document">
            <div className="repl-entry-head">
                <span className="repl-prompt">
                    {entry.ran ? 'document run' : 'document load'}
                    {entry.automatic ? ' · auto' : ''}
                </span>
                <span className="repl-where">{entry.text}</span>
            </div>
            {!entry.result ? (
                <div className="repl-note">Running…</div>
            ) : (
                <DocumentResultView result={entry.result} />
            )}
        </li>
    );
}

function ScopeList({
    label,
    entries,
}: {
    label: string;
    entries: readonly { name: string; kind?: string; type?: string; from?: string }[];
}) {
    if (!entries.length) return null;
    return (
        <div className="repl-scope-group">
            <div className="repl-label">{label}</div>
            <ul className="repl-scope-list">
                {entries.map((entry) => (
                    <li key={`${label}:${entry.from ?? ''}:${entry.name}`}>
                        {entry.kind && (
                            <span className="repl-kind">
                                {kindLabel[entry.kind as keyof typeof kindLabel] ?? entry.kind}
                            </span>
                        )}{' '}
                        <span className="repl-scope-name">{entry.name}</span>
                        {entry.from ? (
                            <span className="repl-type"> from {entry.from}</span>
                        ) : entry.type && entry.type !== entry.name ? (
                            <span className="repl-type"> : {entry.type}</span>
                        ) : null}
                    </li>
                ))}
            </ul>
        </div>
    );
}

/** The definitions and imports in scope. */
function ScopeView({ scope, outOfSync }: { scope: ReplScope; outOfSync: boolean }) {
    const { prelude } = scope;
    const prompt: readonly ReplDeclared[] = scope.prompt;
    return (
        <div className="repl-scope">
            {outOfSync && (
                <div className="repl-scope-stale" role="status">
                    The editor differs from the active document. A valid edit reloads the scope
                    automatically; Run loads it now.
                </div>
            )}
            <div className="repl-scope-groups">
                <ScopeList label="Document" entries={scope.document} />
                <ScopeList label="Imports" entries={scope.imports} />
                <ScopeList label="Prompt" entries={prompt} />
                <details className="repl-prelude">
                    <summary>
                        Prelude · {prelude.types.length} types · {prelude.terms.length} terms
                    </summary>
                    <ScopeList
                        label="Types"
                        entries={prelude.types.map((one) => ({
                            name: one.name,
                            type: one.type,
                        }))}
                    />
                    <ScopeList label="Terms" entries={prelude.terms} />
                </details>
            </div>
        </div>
    );
}

/**
 * A reload proposal above the transcript. It is an `alertdialog` so assistive technology
 * announces it; Continue is focused, Enter activates it, and Escape cancels. Each reason is
 * grouped under the cell whose whole fragment would be removed.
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
            <h3 id="repl-reload-title">Reload the document?</h3>
            <p id="repl-reload-description">
                These prompt declarations cannot be kept with the new document. Continuing removes
                their whole cells; cancelling keeps the old document and session.
            </p>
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

type SessionView = 'transcript' | 'scope';

export function ReplPanel({
    repl,
    source,
    engine,
    visible,
    onFocusPlatform,
}: {
    repl: Repl;
    /** The editor's current source, to compare with the active document. */
    source: string;
    engine?: ReplCellEngine;
    visible: boolean;
    onFocusPlatform?: () => void;
}) {
    const { state, draft } = repl;
    const busy = state.running;
    /** A pending proposal blocks new prompt work, so its versions cannot change underneath it. */
    const promptBlocked = busy || state.proposal !== undefined;
    const [view, setView] = React.useState<SessionView>('transcript');
    const prompt = React.useRef<HTMLTextAreaElement>(null);
    const panel = React.useRef<HTMLDivElement>(null);
    const transcript = React.useRef<HTMLDivElement>(null);
    const wasBusy = React.useRef(false);
    const outOfSync = state.activeSource !== undefined && source !== state.activeSource;

    React.useEffect(() => {
        const element = transcript.current;
        if (element) element.scrollTop = element.scrollHeight;
    }, [state.entries, view, visible]);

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
        setView('transcript');
        void repl.submit(engine);
    };

    return (
        <div className="repl-panel" ref={panel} data-repl-panel id="repl-panel">
            <div className="lower-tabs">
                <Tabs<SessionView>
                    label="Session views"
                    panel="session-view"
                    view={view}
                    setView={setView}
                    views={[
                        { id: 'transcript', label: `Transcript (${state.entries.length})` },
                        { id: 'scope', label: outOfSync ? 'Scope · stale' : 'Scope' },
                    ]}
                />
            </div>
            <div
                className="session-view"
                id="session-view"
                role="tabpanel"
                aria-labelledby={`tab-${view}`}
                tabIndex={0}
            >
                {view === 'scope' && <ScopeView scope={state.scope} outOfSync={outOfSync} />}
                <div
                    hidden={view !== 'transcript'}
                    className="repl-transcript"
                    ref={transcript}
                    tabIndex={0}
                    aria-label="Session transcript"
                    aria-busy={busy}
                >
                    {state.omitted > 0 && (
                        <div className="repl-note">
                            {state.omitted} earlier{' '}
                            {state.omitted === 1 ? 'entry was' : 'entries were'} hidden to keep the
                            transcript small. Accepted declarations are still in the session.
                        </div>
                    )}
                    {state.entries.length === 0 ? (
                        <div className="empty-state">
                            Run the document to load its definitions, then use them here.
                            Declarations (fn, type, const) and one final expression per cell. Submit
                            with Ctrl/Cmd+Enter.
                        </div>
                    ) : (
                        <ol className="repl-entries">
                            {state.entries.map((entry: ReplEntry) =>
                                entry.kind === 'cell' ? (
                                    <CellEntry
                                        key={entry.key}
                                        entry={entry}
                                        onRecall={repl.recallText}
                                    />
                                ) : (
                                    <DocumentEntry key={entry.key} entry={entry} />
                                ),
                            )}
                        </ol>
                    )}
                </div>
            </div>
            {state.suspension && onFocusPlatform && (
                <div className="repl-platform-wait">
                    The program is waiting in the platform pane.
                    <button type="button" onClick={onFocusPlatform}>
                        Focus platform
                    </button>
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
                        // The prompt shortcut submits a cell, never the document.
                        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                            event.preventDefault();
                            event.stopPropagation();
                            submitPrompt();
                        } else if (event.key === 'Escape' && busy) {
                            event.preventDefault();
                            repl.stop();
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
                        Ctrl/Cmd+Enter submits · Enter adds a line · Alt+↑/↓ recalls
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
