import React from 'react';
import {
    describeReplPrelude,
    type ReplDiagnostic,
    type ReplOutcome,
    type ReplSpan,
} from '../src/repl.ts';
import type { ReplEntry } from './repl-session.ts';
import type { Repl } from './useRepl.ts';

const kindLabel = { function: 'fn', constant: 'const', type: 'type' } as const;

/**
 * Every definition the session starts with, pinned above the transcript. Host services are
 * absent: the REPL selects no platform, so they are not in scope.
 */
function PreludeHeader() {
    const prelude = React.useMemo(describeReplPrelude, []);
    const section = (
        label: string,
        entries: readonly { name: string; type?: string }[],
        /** Types show their shape (`Vector(a)`) instead of repeating the bare name. */
        showShape: boolean,
    ) => (
        <div className="repl-prelude-group">
            <div className="repl-label">{label}</div>
            <ul className="repl-prelude-list">
                {entries.map((entry) => (
                    <li key={`${label}:${entry.name}`}>
                        <span className="repl-prelude-name">
                            {showShape && entry.type && entry.type !== entry.name
                                ? entry.type
                                : entry.name}
                        </span>
                        {!showShape && entry.type && entry.type !== entry.name ? (
                            <span className="repl-type"> : {entry.type}</span>
                        ) : null}
                    </li>
                ))}
            </ul>
        </div>
    );
    return (
        <details className="repl-prelude" open>
            <summary>
                Available definitions · {prelude.types.length} types · {prelude.terms.length} terms
            </summary>
            {section('Types', prelude.types, true)}
            {section('Terms', prelude.terms, false)}
        </details>
    );
}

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

function Entry({ entry, onRecall }: { entry: ReplEntry; onRecall: (text: string) => void }) {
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
                        ? 'The cell ran past its time limit and its worker was terminated.'
                        : 'The cell was stopped and its worker was terminated.'}{' '}
                    The session is unchanged.
                </div>
            ) : (
                <div className="repl-result repl-error">
                    <div className="repl-label">Failed</div>
                    {result.message}
                </div>
            )}
        </li>
    );
}

export function ReplPanel({ repl, active }: { repl: Repl; active: boolean }) {
    const { state, draft } = repl;
    const prompt = React.useRef<HTMLTextAreaElement>(null);
    const panel = React.useRef<HTMLDivElement>(null);
    const transcript = React.useRef<HTMLDivElement>(null);
    const wasRunning = React.useRef(false);

    React.useEffect(() => {
        const element = transcript.current;
        if (element) element.scrollTop = element.scrollHeight;
    }, [state.entries]);

    // Keep keyboard focus in the prompt when a cell completes, including when the Stop button
    // that had focus has just become disabled.
    React.useEffect(() => {
        if (wasRunning.current && !state.running) {
            const focus = document.activeElement;
            if (active && (focus === document.body || panel.current?.contains(focus)))
                prompt.current?.focus();
        }
        wasRunning.current = state.running;
    }, [state.running, active]);

    // Focus the prompt when the tab opens.
    React.useEffect(() => {
        if (active && panel.current?.contains(document.activeElement)) prompt.current?.focus();
    }, [active]);

    return (
        <div
            className="repl-panel"
            ref={panel}
            data-repl-panel
            id="repl-panel"
            role="tabpanel"
            aria-labelledby="tab-repl"
            hidden={!active}
        >
            <div className="visually-hidden" role="status" aria-live="polite">
                {state.announcement}
            </div>
            <div
                className="repl-transcript"
                ref={transcript}
                tabIndex={0}
                aria-label="REPL transcript"
                aria-busy={state.running}
            >
                <PreludeHeader />
                {state.omitted > 0 && (
                    <div className="repl-note">
                        {state.omitted} earlier {state.omitted === 1 ? 'entry was' : 'entries were'}{' '}
                        hidden to keep the transcript small. Accepted declarations are still in the
                        session.
                    </div>
                )}
                {state.entries.length === 0 ? (
                    <div className="empty-state">
                        Declarations (fn, type, const) and one final expression per cell. Submit
                        with Ctrl/Cmd+Enter. The session is separate from the source editor.
                    </div>
                ) : (
                    <ol className="repl-entries">
                        {state.entries.map((entry) => (
                            <Entry key={entry.key} entry={entry} onRecall={repl.recallText} />
                        ))}
                    </ol>
                )}
            </div>
            <form
                className="repl-form"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (!state.running) void repl.submit();
                }}
            >
                <textarea
                    ref={prompt}
                    className="repl-textarea"
                    aria-label="REPL input"
                    aria-describedby="repl-hint"
                    rows={3}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    value={draft}
                    onChange={(event) => repl.setDraft(event.target.value)}
                    onKeyDown={(event) => {
                        // Handled here, and kept from the page's shortcut for the source editor.
                        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                            event.preventDefault();
                            event.stopPropagation();
                            if (!state.running) void repl.submit();
                        } else if (event.key === 'Escape' && state.running) {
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
                    <button type="button" onClick={repl.stop} disabled={!state.running}>
                        Stop
                    </button>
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
                        disabled={state.running || draft.trim() === ''}
                    >
                        Submit
                    </button>
                </div>
            </form>
        </div>
    );
}
