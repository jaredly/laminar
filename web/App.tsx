import React from 'react';
import { playgroundExamples as samples, exampleGroups } from './examples.ts';
import { useProgram } from './useProgram.ts';
import { useCompiledProgram } from './useCompiledProgram.ts';
import { SourceEditor, type SourceEditorHandle } from './SourceEditor.tsx';
import { backends, type Backend } from './backends.ts';
import { useInspection } from './useInspection.ts';
import './editor.css';
import { declaredMode } from '../src/frontend/mode.ts';
import type {
    ProvenanceEnd,
    ProvenanceStep,
    ThrowProvenanceGraph,
    TopLevelItem,
} from '../src/compiler-core.ts';
import { throwProvenancePaths } from '../src/compiler-core.ts';
import { formatSource } from './format-source.ts';

type View = 'code' | 'concrete' | 'linear' | 'optimized' | 'typed' | 'types';
const views: { id: View; label: string }[] = [
    { id: 'code', label: 'Generated source' },
    { id: 'concrete', label: 'Concrete IR' },
    { id: 'linear', label: 'Linear IR' },
    { id: 'optimized', label: 'Optimized IR' },
    { id: 'typed', label: 'Typed IR' },
    { id: 'types', label: 'Inferred types' },
];

export function App() {
    const [code, setCode] = React.useState(samples.hello.source);
    const [sample, setSample] = React.useState('hello');
    const [line, setLine] = React.useState('');
    const [backend, setBackend] = React.useState<Backend>('c');
    const [view, setView] = React.useState<View>('code');
    const [copied, setCopied] = React.useState(false);
    const [formatError, setFormatError] = React.useState('');
    const mode = declaredMode(code) ?? 'pure';
    React.useEffect(() => setFormatError(''), [code]);
    const autoformat = () => {
        try {
            setCode(formatSource(code));
            setFormatError('');
        } catch (error) {
            setFormatError(error instanceof Error ? error.message : String(error));
        }
    };
    const [runMode, setRunMode] = React.useState<'reference' | 'compiled'>('reference');
    const reference = useProgram();
    const compiled = useCompiledProgram();
    const runner = runMode === 'compiled' ? compiled : reference;
    const { output, result, status, start, sendLine, sendKey } = runner;
    const stop = () => {
        reference.stop();
        compiled.stop();
    };
    const reset = () => {
        reference.reset();
        compiled.reset();
    };
    const inspection = useInspection(code, backend);
    const editor = React.useRef<SourceEditorHandle>(null);
    const screen = React.useRef<HTMLPreElement>(null);
    const [expanded, setExpanded] = React.useState<string | null>(null);
    const text =
        view === 'types'
            ? (inspection.result?.items ?? [])
                  .map((item) => `${item.name} : ${item.type}`)
                  .join('\n')
            : (inspection.result?.[view] ?? '');
    const diagnostic =
        view === 'linear' && inspection.result?.typed
            ? inspection.result.linearError
            : inspection.result?.error;
    React.useEffect(() => {
        if (status === 'key') screen.current?.focus();
    }, [status]);
    React.useEffect(() => {
        setCopied(false);
    }, [text]);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
        } catch {
            setCopied(false);
        }
    };
    return (
        <main
            className="workspace"
            onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                    event.preventDefault();
                    start(code);
                }
            }}
        >
            <header className="app-header">
                <div className="brand">
                    <span className="brand-mark" aria-hidden="true">
                        λ
                    </span>
                    <div>
                        <h1>Laminar</h1>
                        <p>Compiler playground</p>
                    </div>
                </div>
                <div className="header-actions">
                    <span className="shortcut">⌘ / Ctrl + Enter to run</span>
                    <button onClick={stop} disabled={status === 'idle'}>
                        Stop
                    </button>
                    <button className="primary" onClick={() => start(code)}>
                        ▶ Run
                    </button>
                </div>
            </header>
            <div className="editor-grid">
                <section className="panel source-panel" aria-label="Source editor">
                    <div className="panel-toolbar">
                        <div>
                            <span className="eyebrow">01 / SOURCE</span>
                            <h2>{samples[sample]?.filename ?? 'main.lm'}</h2>
                        </div>
                        <label className="select-label">
                            Example
                            <select
                                value={sample}
                                onChange={(event) => {
                                    const key = event.target.value as keyof typeof samples;
                                    reset();
                                    setLine('');
                                    setSample(key);
                                    setCode(samples[key].source);
                                }}
                            >
                                <option value="custom" disabled>
                                    Custom source
                                </option>
                                {exampleGroups.map((group) => (
                                    <optgroup key={group} label={group}>
                                        {Object.entries(samples)
                                            .filter(([, value]) => value.group === group)
                                            .map(([key, value]) => (
                                                <option key={key} value={key}>
                                                    {value.name}
                                                </option>
                                            ))}
                                    </optgroup>
                                ))}
                            </select>
                        </label>
                    </div>
                    <div className="source-actions">
                        <button onClick={autoformat}>Autoformat</button>
                    </div>
                    {formatError && (
                        <div className="diagnostic" role="alert">
                            {formatError}
                        </div>
                    )}
                    <SourceEditor
                        ref={editor}
                        value={code}
                        onChange={(source) => {
                            setCode(source);
                            setSample('custom');
                        }}
                    />
                    <footer className="panel-footer">
                        <span>
                            Laminar · {typeof mode === 'string' ? `${mode} mode` : 'Unknown mode'}
                        </span>
                        <span>{code.split('\n').length} lines</span>
                    </footer>
                </section>
                <section className="panel console-panel" aria-label="Program console">
                    <div className="console-heading">
                        <h2>
                            <span className={`status-dot ${status !== 'idle' ? 'active' : ''}`} />
                            Console
                        </h2>
                        <label className="select-label">
                            Run
                            <select
                                value={runMode}
                                onChange={(event) => {
                                    reset();
                                    setRunMode(event.target.value as 'reference' | 'compiled');
                                }}
                            >
                                <option value="reference">Reference interpreter</option>
                                <option value="compiled">Compiled TypeScript</option>
                            </select>
                        </label>
                        <span className="console-status">
                            {status === 'key'
                                ? 'Waiting for keys · focus console'
                                : status === 'input'
                                  ? 'Waiting for input'
                                  : status === 'running'
                                    ? 'Running'
                                    : runMode === 'compiled'
                                      ? 'Compiled TypeScript'
                                      : 'Reference interpreter'}
                        </span>
                    </div>
                    <pre
                        className="console-output"
                        ref={screen}
                        tabIndex={0}
                        aria-label="Program output"
                        onKeyDown={(event) => {
                            if (status === 'idle' || event.metaKey || event.ctrlKey || event.altKey)
                                return;
                            const key = event.key === 'Enter' ? '\n' : event.key;
                            if (key.length !== 1 || key.charCodeAt(0) > 127) return;
                            event.preventDefault();
                            sendKey(key);
                        }}
                    >
                        {output || (!result ? 'Run your code to see its output here.' : '')}
                    </pre>
                    {status === 'input' && (
                        <form
                            className="console-input"
                            onSubmit={(event) => {
                                event.preventDefault();
                                sendLine(line);
                                setLine('');
                            }}
                        >
                            <input
                                autoFocus
                                aria-label="Program input"
                                value={line}
                                onChange={(event) => setLine(event.target.value)}
                            />
                            <button type="submit">Send ↵</button>
                        </form>
                    )}
                    {result && <pre className="run-result">{result}</pre>}
                </section>
                <section className="panel compiler-panel" aria-label="Compiler output">
                    <div className="panel-toolbar">
                        <div>
                            <span className="eyebrow">02 / INSPECT</span>
                            <h2>Inside the compiler</h2>
                        </div>
                        <label className="select-label">
                            Backend
                            <select
                                value={backend}
                                onChange={(event) => setBackend(event.target.value as Backend)}
                            >
                                {Object.entries(backends).map(([key, value]) => (
                                    <option key={key} value={key}>
                                        {value.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <div className="output-toolbar">
                        <div className="tabs" role="tablist" aria-label="Compiler views">
                            {views.map((tab, index) => (
                                <button
                                    key={tab.id}
                                    id={`tab-${tab.id}`}
                                    role="tab"
                                    aria-selected={view === tab.id}
                                    aria-controls="compiler-view"
                                    tabIndex={view === tab.id ? 0 : -1}
                                    onClick={() => setView(tab.id)}
                                    onKeyDown={(event) => {
                                        const next =
                                            event.key === 'ArrowRight'
                                                ? (index + 1) % views.length
                                                : event.key === 'ArrowLeft'
                                                  ? (index + views.length - 1) % views.length
                                                  : event.key === 'Home'
                                                    ? 0
                                                    : event.key === 'End'
                                                      ? views.length - 1
                                                      : -1;
                                        if (next >= 0) {
                                            event.preventDefault();
                                            setView(views[next].id);
                                            document
                                                .getElementById(`tab-${views[next].id}`)
                                                ?.focus();
                                        }
                                    }}
                                >
                                    {tab.label}
                                </button>
                            ))}
                        </div>
                        <button
                            className="copy-button"
                            disabled={!text || inspection.pending}
                            onClick={copy}
                        >
                            {copied ? 'Copied' : 'Copy'}
                        </button>
                    </div>
                    <div
                        className="compiler-content"
                        id="compiler-view"
                        role="tabpanel"
                        aria-labelledby={`tab-${view}`}
                        tabIndex={0}
                        aria-busy={inspection.pending}
                    >
                        {inspection.pending ? (
                            <div className="empty-state">Compiling…</div>
                        ) : view === 'types' ? (
                            <>
                                {diagnostic && (
                                    <pre className="diagnostic" role="alert">
                                        {diagnostic}
                                    </pre>
                                )}
                                {inspection.result?.items.length ? (
                                    <InferredTypes
                                        items={inspection.result.items}
                                        throwProvenance={inspection.result.throwProvenance}
                                        expanded={expanded}
                                        onToggle={(key) =>
                                            setExpanded((current) => (current === key ? null : key))
                                        }
                                        onJump={(loc) => editor.current?.focusAt(loc)}
                                    />
                                ) : (
                                    !diagnostic && (
                                        <div className="empty-state">
                                            Add a definition to see its inferred type.
                                        </div>
                                    )
                                )}
                            </>
                        ) : (
                            <>
                                {diagnostic && (
                                    <pre className="diagnostic" role="alert">
                                        {diagnostic}
                                    </pre>
                                )}
                                {text ? (
                                    <pre className="generated-code">{text}</pre>
                                ) : (
                                    !diagnostic && (
                                        <div className="empty-state">
                                            {view === 'linear' && mode === 'dual'
                                                ? 'Linear IR is available for pure mode programs.'
                                                : 'Add an expression to inspect its output.'}
                                        </div>
                                    )
                                )}
                            </>
                        )}
                    </div>
                    <footer className="panel-footer">
                        <span>
                            {view === 'types'
                                ? 'Inferred types of top-level definitions'
                                : view === 'typed'
                                  ? 'Generic, typed IR'
                                  : view === 'optimized'
                                    ? 'Verified generic optimization IR'
                                    : view === 'linear'
                                      ? 'Target-independent linear IR · pure mode'
                                      : view === 'concrete'
                                        ? 'Specialized, target-specific IR'
                                        : 'Emitted source · no native build required'}
                        </span>
                        <span
                            className={diagnostic ? 'error-status' : 'compile-status'}
                            role="status"
                        >
                            {inspection.pending
                                ? 'Updating…'
                                : diagnostic
                                  ? 'Check diagnostics'
                                  : 'Up to date'}
                        </span>
                    </footer>
                </section>
            </div>
        </main>
    );
}

/** What a hop along a route says, with the callee named for a reader rather than an id. */
function stepLabel(step: ProvenanceStep, names: ReadonlyMap<string, string>): string {
    const owner = names.get(step.owner) ?? step.owner;
    const { site } = step;
    if (site.kind === 'throw') return `\`${owner}\` throws here`;
    if (site.kind === 'rethrow') return `\`${owner}\` rethrows here`;
    const callee = site.callee;
    switch (callee.kind) {
        case 'builtin':
            return `\`${owner}\` calls builtin \`${callee.name}\``;
        case 'imported':
            return `\`${owner}\` calls imported \`${callee.name}\``;
        case 'definition':
            return `\`${owner}\` calls \`${names.get(callee.id) ?? callee.name}\``;
        case 'unknown':
            return callee.name
                ? `\`${owner}\` calls \`${callee.name}\``
                : `\`${owner}\` calls a function`;
    }
}

/** Where a route ends, when the end is not one of the steps already shown. */
function endLabel(end: ProvenanceEnd): string | undefined {
    switch (end.kind) {
        case 'builtin':
            return `the compiler stops at builtin \`${end.name}\``;
        case 'imported':
            return `the compiler stops at imported \`${end.name}\``;
        case 'cycle':
            return 'throws through a recursive call';
        case 'declared':
            return 'declared in the signature; never thrown here';
        case 'unknown':
            return `stops at ${end.name ? `\`${end.name}\`` : 'a call'} with no stable definition`;
        default:
            return undefined;
    }
}

function InferredTypes({
    items,
    throwProvenance,
    expanded,
    onToggle,
    onJump,
}: {
    items: TopLevelItem[];
    throwProvenance: ThrowProvenanceGraph;
    expanded: string | null;
    onToggle: (key: string) => void;
    onJump: (offset: number) => void;
}) {
    const [expandedCase, setExpandedCase] = React.useState<string | null>(null);
    const names = new Map(
        throwProvenance.definitions.map((definition) => [definition.id, definition.name]),
    );
    return (
        <ol className="types-list">
            {items.map((item, index) => {
                const key = `${item.name}:${item.loc}`;
                const open = expanded === key && !!item.throws?.length;
                return (
                    <li key={`${index}-${item.loc}`}>
                        <div
                            className="type-item"
                            role="button"
                            tabIndex={0}
                            title={`Jump to ${item.name} in the source`}
                            onClick={() => onJump(item.loc)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault();
                                    onJump(item.loc);
                                }
                            }}
                        >
                            <span className={`type-kind ${item.kind}`}>
                                {item.kind === 'entry'
                                    ? 'expr'
                                    : item.kind === 'constant'
                                      ? 'const'
                                      : 'fn'}
                            </span>
                            <span className="type-name">{item.name}</span>
                            <span className="type-signature">
                                {item.throwsSpan ? (
                                    <>
                                        {item.type.slice(0, item.throwsSpan[0])}
                                        <button
                                            className="type-throws"
                                            title="Show thrown errors"
                                            aria-expanded={open}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                onToggle(key);
                                            }}
                                            onKeyDown={(event) => event.stopPropagation()}
                                        >
                                            {item.type.slice(
                                                item.throwsSpan[0],
                                                item.throwsSpan[1],
                                            )}
                                        </button>
                                        {item.type.slice(item.throwsSpan[1])}
                                    </>
                                ) : (
                                    item.type
                                )}
                            </span>
                        </div>
                        {open && (
                            <ul className="type-exceptions">
                                {item.throws!.map((thrown) => {
                                    const caseKey = `${key}:${thrown.name}`;
                                    const caseOpen = expandedCase === caseKey;
                                    const paths = item.id
                                        ? throwProvenancePaths(
                                              throwProvenance,
                                              item.id,
                                              thrown.name,
                                          )
                                        : [];
                                    const declaredOnly =
                                        paths.length > 0 &&
                                        paths.every((path) => path.end.kind === 'declared');
                                    const count = declaredOnly
                                        ? 'declared in the signature; never thrown here'
                                        : `${paths.length} route${paths.length === 1 ? '' : 's'}`;
                                    return (
                                        <li key={thrown.name}>
                                            <button
                                                className="type-exception"
                                                aria-expanded={caseOpen}
                                                disabled={!item.id}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    setExpandedCase((current) =>
                                                        current === caseKey
                                                            ? null
                                                            : caseKey,
                                                    );
                                                }}
                                                onKeyDown={(event) => event.stopPropagation()}
                                            >
                                                <span>{thrown.type}</span>
                                                {item.id && (
                                                    <span className="type-site-count">
                                                        {count}
                                                    </span>
                                                )}
                                            </button>
                                            {caseOpen && (
                                                <ul className="type-throw-sites">
                                                    {paths.map((path, route) => (
                                                        <li key={route} className="type-route">
                                                            {[...path.steps]
                                                                .reverse()
                                                                .map((step, at) => (
                                                                    <button
                                                                        key={at}
                                                                        className="type-site"
                                                                        title="Jump to this site"
                                                                        onClick={() =>
                                                                            onJump(step.site.loc)
                                                                        }
                                                                    >
                                                                        <span className="type-site-line">
                                                                            line{' '}
                                                                            {step.site.line}
                                                                        </span>
                                                                        {stepLabel(step, names)}
                                                                    </button>
                                                                ))}
                                                            {endLabel(path.end) && (
                                                                <span className="type-site-end">
                                                                    {endLabel(path.end)}
                                                                </span>
                                                            )}
                                                        </li>
                                                    ))}
                                                </ul>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}
