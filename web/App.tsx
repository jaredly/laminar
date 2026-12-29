import React from 'react';
import { CompilerPane, type CompilerView } from './CompilerPane.tsx';
import { ReplPane, ReplStatus } from './ReplPane.tsx';
import { SemanticLegend } from './SemanticLegend.tsx';
import { SourceEditor, type SourceEditorHandle } from './SourceEditor.tsx';
import { readSemanticColors, writeSemanticColors } from './semantic-preference.ts';
import { Tabs } from './Tabs.tsx';
import { backends, defaultBackend, replEngine, type Backend } from './backends.ts';
import { playgroundExamples as samples, exampleGroups } from './examples.ts';
import { formatSource } from './format-source.ts';
import {
    NEW_KEY,
    NEW_PATH,
    clearScratchpad,
    readQueryBase,
    readScratchpad,
    writeQueryBase,
    writeScratchpad,
} from './scratchpad.ts';
import { useInspection } from './useInspection.ts';
import { useRepl } from './useRepl.ts';
import './editor.css';

type View = 'repl' | CompilerView;

function missingRunner(backend: Backend) {
    const name = backend === 'c' ? 'C' : backend === 'go' ? 'Go' : backends[backend].label;
    return `The ${name} backend has no in-browser runner. Choose Reference, TypeScript or Direct Wasm to use the REPL.`;
}

const baseSource = (base: string) => (base === NEW_KEY ? '' : (samples[base]?.source ?? ''));
const basePath = (base: string) => (base === NEW_KEY ? NEW_PATH : samples[base].path);
const validBase = (base: string | undefined): base is string =>
    base !== undefined && (base === NEW_KEY || base in samples);

/** The URL picks the base example; a saved scratchpad restores its edits only for that base. */
function initialEditor() {
    const saved = readScratchpad();
    const queried = readQueryBase();
    const base = validBase(queried) ? queried : validBase(saved?.base) ? saved.base : 'hello';
    return { base, code: saved?.base === base ? saved.code : baseSource(base) };
}

export function App() {
    const [initial] = React.useState(initialEditor);
    const [code, setCode] = React.useState(initial.code);
    // The example (or `new`) the editor started from; edits never change it.
    const [sample, setSample] = React.useState(initial.base);
    // Relative platform headers resolve against the selected example's path, which an edit keeps.
    const path = basePath(sample);
    const [pure, setPure] = React.useState(samples[initial.base]?.pure ?? false);
    const edited = code !== baseSource(sample);
    const [backend, setBackend] = React.useState<Backend>(defaultBackend);
    const [preferredView, setPreferredView] = React.useState<View>('repl');
    const [formatError, setFormatError] = React.useState('');
    const [semanticColors, setSemanticColors] = React.useState(readSemanticColors);
    React.useEffect(() => setFormatError(''), [code]);
    const engine = replEngine(backend);
    const disabledReason = engine === undefined ? missingRunner(backend) : undefined;
    // A forced fallback keeps the REPL preference until the user explicitly chooses a tab.
    const view = preferredView === 'repl' && disabledReason ? 'code' : preferredView;

    const repl = useRepl(pure);
    // A new mode starts a fresh session, even when the editor text is unchanged.
    React.useEffect(() => {
        repl.setDocumentPath(path);
        if (engine !== undefined) repl.setEditorSource(code, engine);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pure, sample, code]);
    // Keep the URL on the base and at most one scratchpad of edits in localStorage.
    React.useEffect(() => {
        writeQueryBase(sample);
        if (edited) writeScratchpad({ base: sample, code });
        else clearScratchpad();
    }, [sample, code, edited]);
    const switchBase = (key: string) => {
        repl.reset();
        setSample(key);
        setPure(samples[key]?.pure ?? false);
        setCode(baseSource(key));
    };
    const autoformat = () => {
        try {
            setCode(formatSource(code));
            setFormatError('');
        } catch (error) {
            setFormatError(error instanceof Error ? error.message : String(error));
        }
    };
    const busy = repl.state.running;
    // Compile-only platform applications check and compile, but only registered hosts run.
    const hostMessage = repl.state.hostMessage;
    const run = () => {
        if (!busy && engine !== undefined && hostMessage === undefined)
            void repl.runDocument(code, { engine });
    };
    const { highlights, ...inspection } = useInspection(code, backend, pure, path, sample);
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
                            !event.nativeEvent.isComposing &&
                            event.keyCode !== 229 &&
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
                            <h2>
                                {samples[sample]?.filename ?? 'main.lm'}
                                {edited ? ' (edited)' : ''}
                            </h2>
                        </div>
                        <label className="select-label">
                            Example
                            <select
                                value={sample}
                                onChange={(event) => {
                                    switchBase(event.target.value);
                                }}
                            >
                                <option value={NEW_KEY}>New (blank)</option>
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
                        <div className="mode-buttons" role="group" aria-label="Language mode">
                            {['Pure', 'Dual'].map((label) => (
                                <button
                                    key={label}
                                    aria-pressed={pure === (label === 'Pure')}
                                    onClick={() => setPure(label === 'Pure')}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                        <button onClick={autoformat}>Autoformat</button>
                        <button onClick={() => switchBase(NEW_KEY)}>New</button>
                        <button onClick={() => switchBase(sample)} disabled={!edited}>
                            Revert
                        </button>
                    </div>
                    <SemanticLegend
                        on={semanticColors}
                        pure={pure}
                        onToggle={(on) => {
                            setSemanticColors(on);
                            writeSemanticColors(on);
                        }}
                    />
                    {formatError && (
                        <div className="diagnostic" role="alert">
                            {formatError}
                        </div>
                    )}
                    <SourceEditor
                        ref={editor}
                        value={code}
                        onChange={setCode}
                        highlights={highlights}
                        semanticColors={semanticColors}
                    />
                    <footer className="panel-footer">
                        <span>Laminar · {pure ? 'pure syntax' : 'dual'}</span>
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
                                disabled={busy || engine === undefined || hostMessage !== undefined}
                                title={disabledReason ?? hostMessage}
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
                        view={view === 'repl' ? undefined : view}
                        backend={backend}
                        {...inspection}
                        pure={pure}
                        scope={repl.state.scope}
                        onJump={(loc) => editor.current?.focusAt(loc)}
                    />
                </section>
            </div>
        </main>
    );
}
