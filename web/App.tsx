import React from 'react';
import { declaredMode } from '../src/frontend/mode.ts';
import { CompilerPane, type CompilerView } from './CompilerPane.tsx';
import { FilesPanel } from './FilesPanel.tsx';
import { ReplPane, ReplStatus } from './ReplPane.tsx';
import { SourceEditor, type SourceEditorHandle } from './SourceEditor.tsx';
import { Tabs } from './Tabs.tsx';
import { backends, defaultBackend, replEngine, type Backend } from './backends.ts';
import { demoIoFiles, demoIoPlatformId } from './browser-platform-state.ts';
import { playgroundExamples as samples, exampleGroups } from './examples.ts';
import { formatSource } from './format-source.ts';
import { useInspection } from './useInspection.ts';
import { useRepl } from './useRepl.ts';
import './editor.css';

type View = 'repl' | CompilerView | 'files';

function missingRunner(backend: Backend) {
    const name = backend === 'c' ? 'C' : backend === 'go' ? 'Go' : backends[backend].label;
    return `The ${name} backend has no in-browser runner. Choose Reference, TypeScript or Direct Wasm to use the REPL.`;
}

export function App() {
    const [code, setCode] = React.useState(samples.hello.source);
    const [sample, setSample] = React.useState('hello');
    const [backend, setBackend] = React.useState<Backend>(defaultBackend);
    const [preferredView, setPreferredView] = React.useState<View>('repl');
    const [formatError, setFormatError] = React.useState('');
    const mode = declaredMode(code) ?? 'pure';
    React.useEffect(() => setFormatError(''), [code]);
    const engine = replEngine(backend);
    const disabledReason = engine === undefined ? missingRunner(backend) : undefined;
    // A forced fallback keeps the REPL preference until the user explicitly chooses a tab.
    const view = preferredView === 'repl' && disabledReason ? 'code' : preferredView;

    // The platform's files outlive a run, so a program can read what an earlier one wrote.
    const repl = useRepl();
    const snapshot = demoIoFiles(repl.getPlatformState(demoIoPlatformId));
    const showFiles = React.useCallback(() => {
        // Preview newly written files from the REPL without interrupting compiler inspection.
        if (engine !== undefined)
            setPreferredView((current) => (current === 'repl' ? 'files' : current));
    }, [engine]);
    /** Feed the newest editor revision to the session only when its backend can run. */
    const changeCode = (source: string) => {
        setCode(source);
        if (engine !== undefined) repl.setEditorSource(source, engine);
    };
    const autoformat = () => {
        try {
            changeCode(formatSource(code));
            setFormatError('');
        } catch (error) {
            setFormatError(error instanceof Error ? error.message : String(error));
        }
    };
    const busy = repl.state.running;
    const run = () => {
        if (!busy && engine !== undefined) void repl.runDocument(code, { engine });
    };
    const inspection = useInspection(code, backend);
    const editor = React.useRef<SourceEditorHandle>(null);
    return (
        <main className="workspace">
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
                <span className="shortcut">⌘ / Ctrl + Enter in the editor to run</span>
            </header>
            <div className="editor-grid">
                <section
                    className="panel source-panel"
                    aria-label="Source editor"
                    onKeyDownCapture={(event) => {
                        if (
                            (event.metaKey || event.ctrlKey) &&
                            event.key === 'Enter' &&
                            event.target instanceof Element &&
                            event.target.closest('.source-editor')
                        ) {
                            // Intercept before CodeJar can handle Enter as a newline.
                            event.preventDefault();
                            event.stopPropagation();
                            run();
                        }
                    }}
                >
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
                                    const key = event.target.value;
                                    repl.reset();
                                    setSample(key);
                                    changeCode(samples[key].source);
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
                            changeCode(source);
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
                <section className="panel workspace-panel" aria-label="Workspace">
                    <div className="panel-toolbar workspace-toolbar">
                        <div>
                            <span className="eyebrow">02 / WORKSPACE</span>
                            <h2>Workspace</h2>
                        </div>
                        <div className="workspace-actions">
                            <label className="select-label">
                                Backend
                                <select
                                    value={backend}
                                    onChange={(event) => {
                                        const next = event.target.value as Backend;
                                        setBackend(next);
                                        // Selection alone never reruns or discards the session.
                                        repl.setEngine(replEngine(next));
                                    }}
                                >
                                    {Object.entries(backends).map(([key, value]) => (
                                        <option key={key} value={key}>
                                            {value.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <ReplStatus status={repl.state.status} busy={busy} />
                            <button type="button" onClick={repl.stop} disabled={!busy}>
                                Stop
                            </button>
                            <button
                                type="button"
                                className="primary"
                                onClick={run}
                                disabled={busy || engine === undefined}
                                title={disabledReason}
                            >
                                Run
                            </button>
                        </div>
                    </div>
                    <div className="output-toolbar">
                        <Tabs<View>
                            label="Workspace views"
                            panel={(id) => `workspace-${id}`}
                            view={view}
                            setView={setPreferredView}
                            views={[
                                {
                                    id: 'repl',
                                    label: 'REPL',
                                    disabledReason,
                                    describedBy: disabledReason ? 'workspace-repl-note' : undefined,
                                },
                                {
                                    id: 'code',
                                    // The WAT is a diagnostic view, not the bytes that run.
                                    label:
                                        backend === 'wasm'
                                            ? 'WAT (diagnostic)'
                                            : 'Generated source',
                                },
                                { id: 'types', label: 'Types' },
                                { id: 'ir', label: 'IR' },
                                {
                                    id: 'files',
                                    label: snapshot.size ? `Files (${snapshot.size})` : 'Files',
                                },
                            ]}
                        />
                    </div>
                    {disabledReason && (
                        <p className="backend-note" id="workspace-repl-note" role="note">
                            {disabledReason}
                        </p>
                    )}
                    <ReplPane repl={repl} source={code} engine={engine} visible={view === 'repl'} />
                    <CompilerPane
                        view={view === 'repl' || view === 'files' ? undefined : view}
                        backend={backend}
                        {...inspection}
                        dualMode={mode === 'dual'}
                        onJump={(loc) => editor.current?.focusAt(loc)}
                    />
                    <div
                        className="workspace-tabpanel"
                        id="workspace-files"
                        role="tabpanel"
                        aria-labelledby="tab-files"
                        tabIndex={0}
                        hidden={view !== 'files'}
                    >
                        <FilesPanel
                            files={snapshot}
                            hidden={view !== 'files'}
                            onWrite={showFiles}
                            onDelete={(path) =>
                                repl.dispatchPlatform(demoIoPlatformId, { kind: 'file', path })
                            }
                            onClear={() =>
                                repl.dispatchPlatform(demoIoPlatformId, { kind: 'clear-files' })
                            }
                        />
                    </div>
                </section>
            </div>
        </main>
    );
}
