import React from 'react';
import { flushSync } from 'react-dom';
import { CompilerPane, type CompilerView } from './CompilerPane.tsx';
import { ReplPane, ReplStatus } from './ReplPane.tsx';
import { SourceEditor, type SourceEditorHandle } from './SourceEditor.tsx';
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
import { useNarrowScreen } from './useNarrowScreen.ts';
import { useRepl } from './useRepl.ts';
import './editor.css';

type View = 'repl' | CompilerView;
/** What fills a narrow screen. The platform is part of the REPL view, shown by itself. */
type Screen = 'screen-editor' | 'screen-repl' | 'screen-platform';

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
    const narrow = useNarrowScreen();
    const [preferredScreen, setScreen] = React.useState<Screen>('screen-editor');
    const screen =
        preferredScreen === 'screen-platform' && view !== 'repl' ? 'screen-repl' : preferredScreen;
    // A run started beside the editor moves on to the platform once the program prints.
    const followOutput = React.useRef(false);
    const chooseScreen = (next: Screen) => {
        followOutput.current = false;
        if (next === 'screen-platform') setPreferredView('repl');
        setScreen(next);
    };
    const showPlatform = React.useCallback(() => {
        followOutput.current = false;
        setScreen('screen-platform');
    }, []);
    React.useEffect(() => {
        if (followOutput.current && repl.state.output) showPlatform();
    }, [repl.state.output, showPlatform]);
    // Compile-only platform applications check and compile, but only registered hosts run.
    const hostMessage = repl.state.hostMessage;
    const run = () => {
        if (busy || engine === undefined || hostMessage !== undefined) return;
        if (narrow && screen === 'screen-editor') {
            chooseScreen('screen-repl');
            followOutput.current = true;
        }
        void repl.runDocument(code, { engine });
    };
    const { highlights, ...inspection } = useInspection(code, backend, pure, path, sample);
    const editor = React.useRef<SourceEditorHandle>(null);
    return (
        <main className="workspace">
            <h1 className="visually-hidden">Laminar playground</h1>
            {narrow && (
                <nav className="screen-bar">
                    <Tabs<Screen>
                        label="Screens"
                        panel={(id) =>
                            id === 'screen-editor' ? 'source-panel' : 'workspace-panel'
                        }
                        view={screen}
                        setView={chooseScreen}
                        views={[
                            { id: 'screen-editor', label: 'Editor' },
                            // A reload that needs an answer must not wait unseen.
                            { id: 'screen-repl', label: repl.state.proposal ? 'REPL •' : 'REPL' },
                            { id: 'screen-platform', label: 'Platform', disabledReason },
                        ]}
                    />
                    {screen === 'screen-editor' && (
                        <button
                            type="button"
                            className="primary"
                            onClick={run}
                            disabled={busy || engine === undefined || hostMessage !== undefined}
                        >
                            Run
                        </button>
                    )}
                </nav>
            )}
            <div className="editor-grid">
                <section
                    id="source-panel"
                    hidden={narrow && screen !== 'screen-editor'}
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
                        <h2>
                            {samples[sample]?.filename ?? 'main.lm'}
                            {edited ? ' (edited)' : ''}
                        </h2>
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
                    />
                    <footer className="panel-footer">
                        <span>Laminar · {pure ? 'pure syntax' : 'dual'}</span>
                        <span>{code.split('\n').length} lines</span>
                    </footer>
                </section>
                <section
                    id="workspace-panel"
                    hidden={narrow && screen === 'screen-editor'}
                    className="panel workspace-panel"
                    aria-label="Workspace"
                >
                    <div className="panel-toolbar workspace-toolbar">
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
                                title={
                                    disabledReason ??
                                    hostMessage ??
                                    '⌘ / Ctrl + Enter in the editor'
                                }
                            >
                                Run
                            </button>
                        </div>
                    </div>
                    <div className="output-toolbar" hidden={narrow && screen === 'screen-platform'}>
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
                    <ReplPane
                        repl={repl}
                        source={code}
                        engine={engine}
                        visible={view === 'repl'}
                        only={
                            narrow
                                ? screen === 'screen-platform'
                                    ? 'platform'
                                    : 'repl'
                                : undefined
                        }
                        onShowPlatform={showPlatform}
                    />
                    <CompilerPane
                        view={view === 'repl' ? undefined : view}
                        backend={backend}
                        {...inspection}
                        pure={pure}
                        scope={repl.state.scope}
                        onJump={(loc) => {
                            // The editor has to be on screen before it can take focus.
                            flushSync(() => chooseScreen('screen-editor'));
                            editor.current?.focusAt(loc);
                        }}
                    />
                </section>
            </div>
        </main>
    );
}
