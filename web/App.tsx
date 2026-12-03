import React from 'react';
import { playgroundExamples as samples, exampleGroups } from './examples.ts';
import { useProgram } from './useProgram.ts';
import { useCompiledProgram } from './useCompiledProgram.ts';
import { SourceEditor, type SourceEditorHandle } from './SourceEditor.tsx';
import { backends, type Backend } from './backends.ts';
import { useInspection } from './useInspection.ts';
import './editor.css';
import { declaredMode } from '../src/frontend/mode.ts';
import { formatSource } from './format-source.ts';

type View = 'code' | 'concrete' | 'linear' | 'optimized' | 'typed';
const views: { id: View; label: string }[] = [
    { id: 'code', label: 'Generated source' },
    { id: 'concrete', label: 'Concrete IR' },
    { id: 'linear', label: 'Linear IR' },
    { id: 'optimized', label: 'Optimized IR' },
    { id: 'typed', label: 'Typed IR' },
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
    const text = inspection.result?.[view] ?? '';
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
                <section className="panel types-panel" aria-label="Inferred types">
                    <div className="panel-toolbar">
                        <div>
                            <span className="eyebrow">02 / TYPES</span>
                            <h2>Inferred types</h2>
                        </div>
                        <span className="types-count">
                            {inspection.pending
                                ? 'Checking…'
                                : `${inspection.result?.items.length ?? 0} items`}
                        </span>
                    </div>
                    {inspection.pending ? (
                        <div className="empty-state">Checking…</div>
                    ) : inspection.result?.items.length ? (
                        <ol className="types-list">
                            {inspection.result.items.map((item, index) => (
                                <li key={`${index}-${item.loc}`}>
                                    <button
                                        className="type-item"
                                        onClick={() => editor.current?.focusAt(item.loc)}
                                        title={`Jump to ${item.name} in the source`}
                                    >
                                        <span className={`type-kind ${item.kind}`}>
                                            {item.kind === 'entry'
                                                ? 'expr'
                                                : item.kind === 'constant'
                                                  ? 'const'
                                                  : 'fn'}
                                        </span>
                                        <span className="type-name">{item.name}</span>
                                        <span className="type-signature">{item.type}</span>
                                    </button>
                                </li>
                            ))}
                        </ol>
                    ) : (
                        <div className="empty-state">
                            {inspection.result?.error
                                ? 'Types are unavailable while the program does not check.'
                                : 'Add a definition to see its inferred type.'}
                        </div>
                    )}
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
                            <span className="eyebrow">03 / INSPECT</span>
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
                            {view === 'typed'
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
