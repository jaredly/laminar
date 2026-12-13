import React from 'react';
import { playgroundExamples as samples, exampleGroups } from './examples.ts';
import { useCompiledProgram } from './useCompiledProgram.ts';
import { SourceEditor, type SourceEditorHandle } from './SourceEditor.tsx';
import { backends, type Backend } from './backends.ts';
import { useInspection } from './useInspection.ts';
import './editor.css';
import { declaredMode } from '../src/frontend/mode.ts';
import type { ThrowProvenanceGraph, ThrowSite, TopLevelItem } from '../src/compiler-core.ts';
import {
    throwProvenanceLeaves,
    throwProvenancePaths,
    throwProvenanceSites,
} from '../src/compiler-core.ts';
import { declaredOnlyLabel, leafLabel, siteLabel, type CaseKind } from './throw-labels.ts';
import { formatSource } from './format-source.ts';
import { useRepl } from './useRepl.ts';
import { ReplPanel, type ReplRunnerView } from './ReplPanel.tsx';
import { MemoryFiles } from './demo-io-host.ts';

type View = 'code' | 'concrete' | 'linear' | 'optimized' | 'typed' | 'types';
const views: { id: View; label: string }[] = [
    { id: 'types', label: 'Inferred types' },
    { id: 'code', label: 'Generated source' },
    { id: 'concrete', label: 'Concrete IR' },
    { id: 'linear', label: 'Linear IR' },
    { id: 'optimized', label: 'Optimized IR' },
    { id: 'typed', label: 'Typed IR' },
];

export function App() {
    const [code, setCode] = React.useState(samples.hello.source);
    const [sample, setSample] = React.useState('hello');
    const [backend, setBackend] = React.useState<Backend>('c');
    const [view, setView] = React.useState<View>('types');
    const [copied, setCopied] = React.useState(false);
    const [formatError, setFormatError] = React.useState('');
    const mode = declaredMode(code) ?? 'pure';
    React.useEffect(() => setFormatError(''), [code]);
    const [runMode, setRunMode] = React.useState<'reference' | 'compiled'>('reference');
    // The platform's files outlive a run, so a program can read what an earlier one wrote.
    const files = React.useMemo(() => new MemoryFiles(), []);
    const compiled = useCompiledProgram(files);
    /** The compiled adapter has its own runner; auto-reload must wait for it. */
    const compiledBusy = React.useRef(false);
    compiledBusy.current = compiled.status !== 'idle';
    const repl = useRepl(files, { externalBusy: () => compiledBusy.current });
    /**
     * Every editor source change is fed to the session, which debounces and prepares only the
     * newest snapshot. Autoformat and example selection take the same path as typing.
     */
    const changeCode = (source: string) => {
        setCode(source);
        repl.setEditorSource(source);
    };
    const autoformat = () => {
        try {
            changeCode(formatSource(code));
            setFormatError('');
        } catch (error) {
            setFormatError(error instanceof Error ? error.message : String(error));
        }
    };
    /** Which runner's terminal is shown: prompt cells always use the reference worker. */
    const [execution, setExecution] = React.useState<'reference' | 'compiled'>('reference');
    // An automatic run always uses the reference worker, so show that terminal while it runs.
    React.useEffect(() => {
        if (repl.state.runAutomatic && repl.state.status !== 'idle') setExecution('reference');
    }, [repl.state.runAutomatic, repl.state.status]);
    // The compiled adapter released the slot: prepare the newest edit held during its run.
    React.useEffect(() => {
        if (compiled.status === 'idle') repl.notifyExternalIdle();
    }, [compiled.status]);
    const busy = repl.state.running || compiled.status !== 'idle';
    const stop = () => {
        if (compiled.status !== 'idle') compiled.stop();
        else repl.stop();
    };
    const run = async () => {
        if (busy) return;
        setExecution(runMode);
        if (runMode === 'reference') {
            await repl.runDocument(code);
        } else {
            // Activate the same checked scope, then run the entry through the compiled adapter.
            const activated = await repl.runDocument(code, { execute: false });
            if (activated.kind === 'activated' && activated.entry) compiled.start(code);
            else if (activated.kind !== 'proposed') compiled.reset();
            // A proposal defers activation; Continue starts the compiled entry.
        }
    };
    /** Confirm the pending reload; the compiled adapter starts after its scope is applied. */
    const continueReload = () => {
        // An automatic reload always runs on the reference worker, which the session starts.
        // Only an explicit compiled Run leaves the entry for `compiled.start` below.
        if (repl.state.proposal?.automatic) {
            repl.continueProposal();
            return;
        }
        const result = repl.continueProposal();
        if (result.kind !== 'activated' || execution !== 'compiled') return;
        if (result.entry) compiled.start(code);
        else compiled.reset();
    };
    const reset = () => {
        repl.reset();
        compiled.reset();
    };
    const runner: ReplRunnerView =
        execution === 'compiled'
            ? {
                  output: compiled.output,
                  result: compiled.result,
                  typeErrors: compiled.typeErrors,
                  status: compiled.status,
                  automatic: false,
                  sendLine: compiled.sendLine,
                  sendKey: compiled.sendKey,
              }
            : {
                  output: repl.state.output,
                  result: repl.state.result,
                  typeErrors: repl.state.typeErrors,
                  status: repl.state.status,
                  automatic: repl.state.runAutomatic,
                  sendLine: repl.sendLine,
                  sendKey: repl.sendKey,
              };
    const inspection = useInspection(code, backend);
    const editor = React.useRef<SourceEditorHandle>(null);
    const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set());
    const text =
        view === 'types'
            ? (inspection.result?.items ?? [])
                  .map((item) => `${item.name} : ${item.type}`)
                  .join('\n')
            : (inspection.result?.[view] ?? '');
    // Deferred type errors come with output, so the linear view shows them beside its own.
    const diagnostic =
        view === 'linear' && inspection.result?.typed
            ? [inspection.result.error, inspection.result.linearError]
                  .filter(Boolean)
                  .join('\n\n') || undefined
            : inspection.result?.error;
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
                    // The REPL panel handles its own submit; it must never run the source editor.
                    if ((event.target as Element).closest('[data-repl-panel]')) return;
                    event.preventDefault();
                    run();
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
                    <button onClick={stop} disabled={!busy}>
                        Stop
                    </button>
                    <button className="primary" onClick={run} disabled={busy}>
                        ▶ Run
                    </button>
                </div>
            </header>
            <div className="editor-grid session-open">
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
                <section className="panel console-panel" aria-label="Session">
                    <ReplPanel
                        repl={repl}
                        source={code}
                        runner={runner}
                        runnerKind={execution}
                        busy={busy}
                        runMode={runMode}
                        onRunMode={(mode) => {
                            if (mode === runMode) return;
                            compiled.reset();
                            setRunMode(mode);
                        }}
                        onRun={run}
                        onStop={stop}
                        onReset={reset}
                        onPromptRun={() => setExecution('reference')}
                        onReloadContinue={continueReload}
                        onReloadCancel={() => repl.cancelProposal()}
                        files={files}
                    />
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
                                        effectProvenance={inspection.result.effectProvenance}
                                        expanded={expanded}
                                        onToggle={(key) =>
                                            setExpanded((current) => {
                                                const next = new Set(current);
                                                if (!next.delete(key)) next.add(key);
                                                return next;
                                            })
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

function InferredTypes({
    items,
    throwProvenance,
    effectProvenance,
    expanded,
    onToggle,
    onJump,
}: {
    items: TopLevelItem[];
    throwProvenance: ThrowProvenanceGraph;
    effectProvenance: ThrowProvenanceGraph;
    expanded: ReadonlySet<string>;
    onToggle: (key: string) => void;
    onJump: (offset: number) => void;
}) {
    return (
        <ol className="types-list">
            {items.map((item, index) => {
                const key = `${item.name}:${item.loc}`;
                const lists: AbbreviatedList[] = [
                    {
                        key: `${key}:errors`,
                        kind: 'error',
                        span: item.throwsSpan,
                        title: 'Show thrown errors',
                        graph: throwProvenance,
                        cases: item.throws ?? [],
                    },
                    {
                        key: `${key}:effects`,
                        kind: 'effect',
                        span: item.effectsSpan,
                        title: 'Show effects',
                        graph: effectProvenance,
                        cases: (item.effects ?? []).map((name) => ({ name, type: name })),
                    },
                ];
                /** The type, with each abbreviation made a button. */
                const signature: React.ReactNode[] = [];
                let written = 0;
                for (const list of lists) {
                    if (!list.span) continue;
                    const [start, end] = list.span;
                    signature.push(
                        item.type.slice(written, start),
                        <button
                            key={list.key}
                            className={`type-abbreviation ${list.kind}`}
                            title={list.title}
                            aria-expanded={expanded.has(list.key)}
                            onClick={(event) => {
                                event.stopPropagation();
                                onToggle(list.key);
                            }}
                            onKeyDown={(event) => event.stopPropagation()}
                        >
                            {item.type.slice(start, end)}
                        </button>,
                    );
                    written = end;
                }
                signature.push(item.type.slice(written));
                return (
                    <li key={`${index}-${item.loc}`}>
                        {item.description && (
                            <div className="type-description">{item.description}</div>
                        )}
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
                            <span className="type-signature">{signature}</span>
                        </div>
                        {lists.map(
                            (list) =>
                                list.span &&
                                expanded.has(list.key) && (
                                    <CaseRoutes
                                        key={list.key}
                                        list={list}
                                        id={item.id}
                                        onJump={onJump}
                                    />
                                ),
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

/** What one `[N ...]` abbreviation stands for. */
type AbbreviatedList = {
    key: string;
    kind: CaseKind;
    span?: [number, number];
    title: string;
    graph: ThrowProvenanceGraph;
    cases: { name: string; type: string }[];
};

/** The cases of an opened abbreviation, each with the routes to where it arises. */
function CaseRoutes({
    list: { kind, graph, cases },
    id,
    onJump,
}: {
    list: AbbreviatedList;
    id: TopLevelItem['id'];
    onJump: (offset: number) => void;
}) {
    const [expandedCase, setExpandedCase] = React.useState<string | null>(null);
    /** Whether the open case is showing final sites rather than immediate ones. */
    const [showLeaves, setShowLeaves] = React.useState(false);
    const names = new Map(graph.definitions.map((definition) => [definition.id, definition.name]));
    return (
        <ul className={`type-cases ${kind}`}>
            {cases.map((listed) => {
                const caseOpen = expandedCase === listed.name;
                const paths = id ? throwProvenancePaths(graph, id, listed.name) : [];
                const sites = id ? throwProvenanceSites(graph, id, listed.name) : [];
                const leaves = id ? throwProvenanceLeaves(graph, id, listed.name) : [];
                const declaredOnly =
                    paths.length > 0 && paths.every((path) => path.end.kind === 'declared');
                const count = declaredOnly
                    ? declaredOnlyLabel(kind)
                    : `${paths.length} route${paths.length === 1 ? '' : 's'}`;
                // A toggle only helps when a route leaves this body or ends somewhere other
                // than the immediate site it shows.
                const canToggle = paths.some(
                    (path) =>
                        path.steps.length > 1 ||
                        ['declared', 'callback', 'cycle', 'parameter'].includes(path.end.kind),
                );
                const siteButton = (
                    owner: string,
                    site: ThrowSite,
                    routes: number = 1,
                    ending?: string,
                ) => (
                    <button
                        className="type-site"
                        title="Jump to this site"
                        onClick={() => onJump(site.loc)}
                    >
                        <span className="type-site-line">line {site.line}</span>
                        {ending ?? siteLabel(owner, site, names)}
                        {routes > 1 && <span className="type-route-count">×{routes}</span>}
                    </button>
                );
                return (
                    <li key={listed.name}>
                        <button
                            className="type-case"
                            aria-expanded={caseOpen}
                            disabled={!id}
                            onClick={() => {
                                setShowLeaves(false);
                                setExpandedCase(caseOpen ? null : listed.name);
                            }}
                        >
                            <span>{listed.type}</span>
                            {id && <span className="type-site-count">{count}</span>}
                        </button>
                        {caseOpen && (
                            <div className="type-sites">
                                {showLeaves ? (
                                    <ul className="type-throw-sites">
                                        {leaves.map((leaf, at) => (
                                            <li key={at}>
                                                {leaf.site ? (
                                                    siteButton(
                                                        leaf.owner ?? id!,
                                                        leaf.site,
                                                        leaf.count,
                                                        // A parameter's lens says more than the call that ends it.
                                                        leaf.end.kind === 'parameter'
                                                            ? leafLabel(leaf, names, kind)
                                                            : undefined,
                                                    )
                                                ) : (
                                                    <span className="type-site-end">
                                                        {leafLabel(leaf, names, kind)}
                                                    </span>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                ) : sites.length ? (
                                    <ul className="type-throw-sites">
                                        {sites.map((site, at) => (
                                            <li key={at}>{siteButton(id!, site)}</li>
                                        ))}
                                    </ul>
                                ) : (
                                    <span className="type-site-end">{declaredOnlyLabel(kind)}</span>
                                )}
                                {canToggle && (
                                    <button
                                        className="type-leaf-toggle"
                                        aria-pressed={showLeaves}
                                        onClick={() => setShowLeaves(!showLeaves)}
                                    >
                                        {showLeaves ? 'Show first level' : 'Show final sites'}
                                    </button>
                                )}
                            </div>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
