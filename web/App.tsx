import React from 'react';
import { flushSync } from 'react-dom';
import type { VirtualProject } from '../src/language-service/virtual-project.ts';
import { moduleDirectory } from '../src/module-path.ts';
import { sameOverlay } from '../src/project-files.ts';
import { CompilerPane, type CompilerView } from './CompilerPane.tsx';
import { ReplPane, ReplStatus } from './ReplPane.tsx';
import { ExampleBrowser } from './ExampleBrowser.tsx';
import { ProjectFiles } from './ProjectFiles.tsx';
import { SourceEditor, type SourceEditorHandle } from './SourceEditor.tsx';
import { createEditorLanguage } from './editor/language.ts';
import { normalizeLineEndings } from './editor/sync.ts';
import { Tabs } from './Tabs.tsx';
import { backends, defaultBackend, replEngine, type Backend } from './backends.ts';
import { playgroundExamples as samples, exampleFileSource } from './examples.ts';
import { formatSource } from './format-source.ts';
import {
    NEW_KEY,
    NEW_PATH,
    readQueryBase,
    readScratchpad,
    restoreScratchpad,
    type Scratchpad,
    writeQueryBase,
    writeScratchpad,
} from './scratchpad.ts';
import { sharedChecker } from './shared-checker.ts';
import { useInspection } from './useInspection.ts';
import { useNarrowScreen } from './useNarrowScreen.ts';
import { useRepl } from './useRepl.ts';
import {
    gameHostPath,
    gameHostPackageName,
    gameHostStatePath,
    type HostDiagnostic,
} from './host-draft.ts';
import { buildGameHost } from './host-runner.ts';
import './editor.css';

type View = 'repl' | CompilerView;
/** What fills a narrow screen. The platform is part of the REPL view, shown by itself. */
type Screen = 'screen-editor' | 'screen-repl' | 'screen-platform';

function missingRunner(backend: Backend) {
    const name = backend === 'c' ? 'C' : backend === 'go' ? 'Go' : backends[backend].label;
    return `The ${name} backend has no in-browser runner. Choose Reference, TypeScript or Direct Wasm to use the REPL.`;
}

function projectBase(id: string) {
    const example = Object.hasOwn(samples, id) ? samples[id] : undefined;
    if (!example && id !== NEW_KEY) return undefined;
    const entryPath = example?.entryPath ?? NEW_PATH;
    const appFiles = example?.appFiles ?? [entryPath];
    const basePlatform = example?.platform;
    const platform =
        basePlatform?.name === gameHostPackageName
            ? { ...basePlatform, files: [...basePlatform.files, gameHostPath, gameHostStatePath] }
            : basePlatform;
    const hasFile = (path: string) => appFiles.includes(path) || !!platform?.files.includes(path);
    const baseSource = (path: string) => {
        const source = example
            ? exampleFileSource(example, path)
            : path === NEW_PATH
              ? ''
              : undefined;
        return source === undefined ? undefined : normalizeLineEndings(source);
    };
    const readOnly = (path: string) =>
        path.endsWith('/platform.json') || path === gameHostStatePath;
    return {
        entryPath,
        appFiles,
        platform,
        pure: example?.pure ?? false,
        title: example?.name ?? 'New project',
        baseSource,
        hasFile,
        readOnly,
        editableSource: (path: string) => (readOnly(path) ? undefined : baseSource(path)),
    };
}

function sampleDraft(id: string): Scratchpad {
    return restoreScratchpad(id, undefined, projectBase);
}

function snapshot(
    draft: Scratchpad,
    project: NonNullable<ReturnType<typeof projectBase>>,
): VirtualProject {
    const { base, pure, edits } = draft;
    const entryPath = project.entryPath;
    return {
        example: base,
        entryPath,
        entrySource: edits[entryPath] ?? project.baseSource(entryPath)!,
        pure,
        overlay: Object.fromEntries(
            Object.entries(edits).filter(([path]) => path !== entryPath && path.endsWith('.lm')),
        ),
    };
}

export function App() {
    const [draft, setDraft] = React.useState(() =>
        restoreScratchpad(readQueryBase(), readScratchpad(), projectBase),
    );
    const currentDraft = React.useRef(draft);
    const { base: sample, activePath, pure, edits } = draft;
    const project = React.useMemo(() => projectBase(sample)!, [sample]);
    const hostDraft = edits[gameHostPath];
    const previousProject = React.useRef<VirtualProject | undefined>(undefined);
    const nextProject = snapshot(draft, project);
    const previous = previousProject.current;
    const current =
        previous &&
        previous.example === nextProject.example &&
        previous.pure === nextProject.pure &&
        previous.entrySource === nextProject.entrySource &&
        sameOverlay(previous.overlay, nextProject.overlay)
            ? previous
            : nextProject;
    previousProject.current = current;
    const { entryPath: path, entrySource, overlay } = current;
    const code = edits[activePath] ?? project.baseSource(activePath)!;
    const edited = Object.keys(edits).length > 0;
    const activeEdited = Object.hasOwn(edits, activePath);
    const activeReadOnly = project.readOnly(activePath);
    const [projectSession, setProjectSession] = React.useState(0);
    const editor = React.useRef<SourceEditorHandle>(null);
    const [language] = React.useState(() => createEditorLanguage(sharedChecker(), { pure }));
    const [browserOpen, setBrowserOpen] = React.useState(false);
    const browseButton = React.useRef<HTMLButtonElement>(null);
    const focusEntry = React.useRef(false);
    const build = React.useRef<AbortController | undefined>(undefined);
    const buildRevision = React.useRef(0);
    const builtDrafts = React.useRef(new Map<number, string>());
    const [building, setBuilding] = React.useState(false);
    const [hostDiagnostics, setHostDiagnostics] = React.useState<HostDiagnostic[]>([]);
    const cancelBuild = () => {
        repl.cancelRebuild();
        if (!build.current) return;
        build.current.abort();
        build.current = undefined;
        setBuilding(false);
    };
    React.useEffect(() => () => build.current?.abort(), []);
    React.useEffect(() => language.connect(), [language]);
    React.useEffect(() => {
        if (!focusEntry.current) return;
        focusEntry.current = false;
        editor.current?.focus();
    });

    function updateDraft(next: Scratchpad) {
        if (currentDraft.current === next) return;
        const previous = currentDraft.current;
        if (
            previous.edits !== next.edits ||
            previous.pure !== next.pure ||
            previous.base !== next.base
        )
            cancelBuild();
        if (previous.edits[gameHostPath] !== next.edits[gameHostPath]) {
            repl.noteEditorChange();
            setHostDiagnostics([]);
        }
        currentDraft.current = next;
        setDraft(next);
    }

    function editFile(path: string, source: string) {
        const previous = currentDraft.current;
        const original = project.editableSource(path);
        if (original === undefined || (previous.edits[path] ?? original) === source)
            return previous;
        const edits = { ...previous.edits };
        if (source === original) delete edits[path];
        else edits[path] = source;
        const next = { ...previous, edits };
        updateDraft(next);
        return next;
    }

    function flushEditor(source?: string) {
        const buffer = editor.current?.buffer();
        return buffer === undefined
            ? currentDraft.current
            : editFile(buffer.path, source ?? buffer.source);
    }

    function openFile(path: string) {
        if (!project.hasFile(path)) return false;
        const previous = flushEditor();
        if (path !== previous.activePath) updateDraft({ ...previous, activePath: path });
        setFormatError('');
        return true;
    }
    const [backend, setBackend] = React.useState<Backend>(defaultBackend);
    const [preferredView, setPreferredView] = React.useState<View>('repl');
    const [formatError, setFormatError] = React.useState('');
    React.useEffect(() => setFormatError(''), [activePath, code]);
    const engine = replEngine(backend);
    const disabledReason = engine === undefined ? missingRunner(backend) : undefined;
    // A forced fallback keeps the REPL preference until the user explicitly chooses a tab.
    const view = preferredView === 'repl' && disabledReason ? 'code' : preferredView;

    const repl = useRepl(pure);
    React.useLayoutEffect(() => {
        repl.setDocumentPath(path);
        if (engine !== undefined) repl.setEditorSource(entrySource, engine, overlay);
        // Backend selection is handled by its own control without preparing a reload.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [current, projectSession]);
    React.useEffect(() => {
        writeQueryBase(sample);
        writeScratchpad(draft);
    }, [sample, draft]);
    const switchBase = (key: string) => {
        repl.resetProject();
        builtDrafts.current.clear();
        setHostDiagnostics([]);
        setProjectSession((session) => session + 1);
        updateDraft(sampleDraft(key));
        setFormatError('');
        focusEntry.current = true;
    };
    const newProject = () => {
        const previous = flushEditor();
        if (
            Object.keys(previous.edits).length > 0 &&
            !window.confirm('Discard this project’s edits?')
        )
            return;
        switchBase(NEW_KEY);
    };
    const autoformat = () => {
        const current = editor.current?.buffer()?.source ?? code;
        try {
            editFile(activePath, formatSource(current));
            setFormatError('');
        } catch (error) {
            setFormatError(error instanceof Error ? error.message : String(error));
        }
    };
    const revertFile = () => {
        const original = project.editableSource(activePath);
        if (original !== undefined) editFile(activePath, original);
    };
    const revertProject = () => {
        const previous = flushEditor();
        updateDraft({ ...previous, edits: {} });
        setProjectSession((session) => session + 1);
    };
    const busy = repl.state.running;
    const canRestart = repl.state.hostRevision !== undefined && !repl.state.cellBusy;
    const hostProject = project.platform?.name === gameHostPackageName;
    const hostEditor = activePath === gameHostPath;
    const hostRevision = repl.state.hostRevision;
    const pendingHost =
        hostRevision === undefined
            ? hostDraft !== undefined
            : hostDraft !== builtDrafts.current.get(hostRevision);
    const stop = () => {
        cancelBuild();
        repl.stop();
    };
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
    const showRun = () => {
        if (narrow && screen === 'screen-editor') {
            chooseScreen('screen-repl');
            followOutput.current = true;
        }
    };
    // Mod-Enter runs the project entry with the shipped host, even from the host editor.
    const run = (source?: string, args?: unknown) => {
        if ((busy && !canRestart) || engine === undefined || hostMessage !== undefined) return;
        cancelBuild();
        const latest = snapshot(flushEditor(source), project);
        showRun();
        repl.setDocumentPath(latest.entryPath);
        repl.setEditorSource(latest.entrySource, engine, latest.overlay);
        void repl.runDocument(latest.entrySource, { engine, overlay: latest.overlay, args });
    };
    const rebuildHost = async () => {
        const draft = flushEditor();
        const source = draft.edits[gameHostPath];
        if (source === undefined || engine === undefined || hostMessage !== undefined) return;
        cancelBuild();
        const latest = snapshot(draft, project);
        const request = new AbortController();
        build.current = request;
        setBuilding(true);
        setHostDiagnostics([]);
        try {
            const result = await buildGameHost(source, request.signal);
            if (request.signal.aborted) {
                if ('worker' in result) result.worker.terminate();
                return;
            }
            if ('diagnostics' in result) {
                setHostDiagnostics(result.diagnostics);
                return;
            }
            const revision = ++buildRevision.current;
            for (const key of builtDrafts.current.keys()) {
                if (key !== hostRevision) builtDrafts.current.delete(key);
            }
            builtDrafts.current.set(revision, source);
            showRun();
            repl.setDocumentPath(latest.entryPath);
            repl.setEditorSource(latest.entrySource, engine, latest.overlay);
            const outcome = await repl.runDocument(latest.entrySource, {
                engine,
                overlay: latest.overlay,
                rebuiltHost: { revision, worker: result.worker },
            });
            if (!request.signal.aborted && outcome.kind === 'rejected')
                setHostDiagnostics([{ message: outcome.message }]);
        } catch (error) {
            if (!request.signal.aborted) setHostDiagnostics([{ message: String(error) }]);
        } finally {
            if (build.current === request) {
                build.current = undefined;
                setBuilding(false);
            }
        }
    };
    const { highlights, ...inspection } = useInspection(
        entrySource,
        backend,
        pure,
        path,
        sample,
        overlay,
    );
    const activeFileLabel =
        activePath.startsWith(`${project.platform?.root}/`) &&
        project.platform?.files.includes(activePath)
            ? activePath.slice(project.platform.root.length + 1)
            : activePath.startsWith(`${moduleDirectory(path)}/`)
              ? activePath.slice(moduleDirectory(path).length + 1)
              : activePath;
    const jumpToFile = (target: string, offset: number) => {
        flushSync(() => {
            if (openFile(target)) chooseScreen('screen-editor');
        });
        if (currentDraft.current.activePath === target) editor.current?.focusAt(offset);
    };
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
                            onClick={() => run()}
                            disabled={
                                (busy && !canRestart) ||
                                engine === undefined ||
                                hostMessage !== undefined
                            }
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
                >
                    <div className="panel-toolbar">
                        <h2>{project.title}</h2>
                        <div className="project-toolbar">
                            <button
                                ref={browseButton}
                                type="button"
                                aria-haspopup="dialog"
                                aria-controls="example-browser"
                                onClick={() => {
                                    flushEditor();
                                    setBrowserOpen(true);
                                }}
                            >
                                Browse examples
                            </button>
                            <button type="button" onClick={newProject}>
                                New
                            </button>
                        </div>
                    </div>
                    <ExampleBrowser
                        open={browserOpen}
                        examples={samples}
                        activeId={sample}
                        hasEdits={edited}
                        openerRef={browseButton}
                        onClose={() => setBrowserOpen(false)}
                        onSelect={(key) => {
                            if (key !== sample) switchBase(key);
                            else editor.current?.focus();
                        }}
                    />
                    <div className="source-actions">
                        <div className="mode-buttons" role="group" aria-label="Language mode">
                            {['Pure', 'Dual'].map((label) => (
                                <button
                                    key={label}
                                    aria-pressed={pure === (label === 'Pure')}
                                    onClick={() =>
                                        updateDraft({ ...flushEditor(), pure: label === 'Pure' })
                                    }
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                        <button
                            onClick={autoformat}
                            disabled={activeReadOnly || !activePath.endsWith('.lm')}
                        >
                            Autoformat
                        </button>
                        <button onClick={revertFile} disabled={!activeEdited}>
                            Revert file
                        </button>
                        <button onClick={revertProject} disabled={!edited}>
                            Revert project
                        </button>
                    </div>
                    {hostProject && (
                        <div className="host-editor-controls">
                            <span role="status">
                                {hostRevision === undefined
                                    ? 'Shipped host'
                                    : `Rebuilt host revision ${hostRevision}`}
                                {pendingHost &&
                                    (hostDraft === undefined
                                        ? ' · Shipped host selected for next Run'
                                        : ' · Host edits pending rebuild')}
                            </span>
                            {hostDraft !== undefined && (
                                <button
                                    type="button"
                                    onClick={() => void rebuildHost()}
                                    disabled={
                                        engine === undefined ||
                                        hostMessage !== undefined ||
                                        repl.state.cellBusy
                                    }
                                >
                                    Rebuild host and run
                                </button>
                            )}
                            {building && (
                                <button type="button" onClick={cancelBuild}>
                                    Stop host build
                                </button>
                            )}
                        </div>
                    )}
                    {hostEditor && (
                        <p className="host-editor-scope">
                            Edit the worker’s createHost operations and frame loop. Runs use the
                            shipped engine settings, entry call, input handling, and canvas view.
                        </p>
                    )}
                    {hostDiagnostics.length > 0 && (
                        <ul aria-label="Host diagnostics" className="host-diagnostics">
                            {hostDiagnostics.map(({ path, from, line, column, message }, index) => (
                                <li key={index}>
                                    {path && from !== undefined && project.hasFile(path) ? (
                                        <button
                                            type="button"
                                            onClick={() => jumpToFile(path, from)}
                                        >
                                            {path.slice(path.lastIndexOf('/') + 1)}:{line}:{column}{' '}
                                            {message}
                                        </button>
                                    ) : (
                                        message
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                    {formatError && (
                        <div className="diagnostic" role="alert">
                            {formatError}
                        </div>
                    )}
                    <div className="project-editor" data-narrow={narrow}>
                        <ProjectFiles
                            key={sample}
                            appFiles={project.appFiles}
                            platform={project.platform}
                            narrow={narrow}
                            activePath={activePath}
                            edits={edits}
                            onOpen={openFile}
                        />
                        <div className="project-buffer">
                            <div className="project-file-heading">
                                {activeFileLabel}
                                {activeReadOnly ? ' (read only)' : activeEdited ? ' (edited)' : ''}
                            </div>
                            <SourceEditor
                                ref={editor}
                                value={code}
                                onChange={editFile}
                                onRun={run}
                                projectSession={projectSession}
                                language={language}
                                path={activePath}
                                project={current}
                                readOnly={activeReadOnly}
                                openEditable={(target) => {
                                    if (!project.hasFile(target)) return null;
                                    flushSync(() => openFile(target));
                                    return editor.current?.view() ?? null;
                                }}
                                highlights={activePath === path ? highlights : undefined}
                            />
                        </div>
                    </div>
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
                                        cancelBuild();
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
                            <button type="button" onClick={stop} disabled={!busy && !building}>
                                Stop
                            </button>
                            <button
                                type="button"
                                className="primary"
                                onClick={() => run()}
                                disabled={
                                    (busy && !canRestart) ||
                                    engine === undefined ||
                                    hostMessage !== undefined
                                }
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
                        source={entrySource}
                        engine={engine}
                        onPlatformStart={(args) => run(undefined, args)}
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
                        entryPath={path}
                        canJump={project.hasFile}
                        onJump={jumpToFile}
                    />
                </section>
            </div>
        </main>
    );
}
