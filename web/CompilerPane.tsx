import React from 'react';
import type { Backend } from './backends.ts';
import { InferredTypes, ScopeEntries } from './InferredTypes.tsx';
import type { Inspection } from './inspect.ts';
import type { ReplScope } from './repl-session.ts';

const compilerViews = ['code', 'types', 'ir'] as const;
export type CompilerView = (typeof compilerViews)[number];

type IrView = 'typed' | 'optimized' | 'linear' | 'concrete';
const irViews: readonly { id: IrView; label: string }[] = [
    { id: 'typed', label: 'Typed' },
    { id: 'optimized', label: 'Optimized' },
    { id: 'linear', label: 'Linear' },
    { id: 'concrete', label: 'Concrete' },
];
const descriptions = {
    types: 'Inferred types of top-level definitions',
    typed: 'Generic, typed IR',
    optimized: 'Verified generic optimization IR',
    linear: 'Target-independent linear IR · pure syntax',
    concrete: 'Specialized, target-specific IR',
    code: 'Emitted source · no native build required',
};

export function CompilerPane({
    view,
    backend,
    result,
    pending,
    pure,
    scope,
    entryPath,
    canJump,
    onJump,
}: {
    view?: CompilerView;
    backend: Backend;
    result?: Inspection;
    pending: boolean;
    pure: boolean;
    /** The active REPL scope, for the Types tab's Imports, REPL and Prelude sections. */
    scope: ReplScope;
    entryPath: string;
    canJump: (path: string) => boolean;
    onJump: (path: string, offset: number) => void;
}) {
    const [ir, setIr] = React.useState<IrView>('typed');
    const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set());
    const selected = ir === 'linear' && !pure ? 'typed' : ir;
    const output = view === 'ir' ? selected : view;
    const text = output && output !== 'types' ? result?.[output] : undefined;
    // Deferred type errors come with output, so the linear view shows them beside its own.
    const diagnostic =
        output === 'linear' && result?.typed
            ? [result.error, result.linearError].filter(Boolean).join('\n\n') || undefined
            : result?.error;
    const locations = result?.diagnosticLocations?.filter(({ path }) => canJump(path));
    const referenceCode = view === 'code' && backend === 'reference';
    return compilerViews.map((one) => (
        <div
            className="workspace-tabpanel"
            id={`workspace-${one}`}
            key={one}
            role="tabpanel"
            aria-labelledby={`tab-${one}`}
            hidden={view !== one}
        >
            {view === one && output && (
                <>
                    {view === 'ir' && (
                        <div className="ir-toolbar">
                            <label className="select-label">
                                IR
                                <select
                                    value={selected}
                                    onChange={(event) => setIr(event.target.value as IrView)}
                                >
                                    {irViews
                                        .filter((option) => pure || option.id !== 'linear')
                                        .map((option) => (
                                            <option key={option.id} value={option.id}>
                                                {option.label}
                                            </option>
                                        ))}
                                </select>
                            </label>
                        </div>
                    )}
                    <div className="compiler-content" tabIndex={0} aria-busy={pending}>
                        {pending ? (
                            <div className="empty-state">Compiling…</div>
                        ) : (
                            <>
                                {diagnostic && (
                                    <>
                                        <pre className="diagnostic" role="alert">
                                            {diagnostic}
                                        </pre>
                                        {!!locations?.length && (
                                            <ul
                                                className="diagnostic-locations"
                                                aria-label="Diagnostic locations"
                                            >
                                                {locations.map(({ path, offset, line, column }) => (
                                                    <li key={`${path}:${offset}`}>
                                                        <button
                                                            type="button"
                                                            onClick={() => onJump(path, offset)}
                                                        >
                                                            {path.replace(/^\/playground\//, '')}:
                                                            {line}:{column}
                                                        </button>
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </>
                                )}
                                {referenceCode ? (
                                    <div className="empty-state">
                                        The Reference interpreter evaluates the program directly and
                                        does not generate source.
                                    </div>
                                ) : view === 'types' ? (
                                    <TypesView
                                        result={result}
                                        diagnostic={diagnostic}
                                        scope={scope}
                                        expanded={expanded}
                                        onToggle={(key) =>
                                            setExpanded((current) => {
                                                const next = new Set(current);
                                                if (!next.delete(key)) next.add(key);
                                                return next;
                                            })
                                        }
                                        onJump={(offset) => onJump(entryPath, offset)}
                                    />
                                ) : text ? (
                                    <pre className="generated-code">{text}</pre>
                                ) : (
                                    !diagnostic && (
                                        <div className="empty-state">
                                            {output === 'concrete' &&
                                            (backend === 'ts' || backend === 'reference')
                                                ? 'This backend does not lower to concrete IR.'
                                                : 'Add an expression to inspect its output.'}
                                        </div>
                                    )
                                )}
                            </>
                        )}
                    </div>
                    <footer className="panel-footer">
                        <span>
                            {referenceCode ? 'Reference interpreter' : descriptions[output]}
                        </span>
                        <span
                            className={diagnostic ? 'error-status' : 'compile-status'}
                            role="status"
                        >
                            {pending
                                ? 'Updating…'
                                : diagnostic
                                  ? 'Check diagnostics'
                                  : 'Up to date'}
                        </span>
                    </footer>
                </>
            )}
        </div>
    ));
}

/**
 * The merged Types tab: the active document's inferred types with their provenance and
 * jump-to-source, then the session's imports, REPL declarations and the prelude. Only the
 * document rows are clickable; everything else is plain text in the same row layout.
 */
function TypesView({
    result,
    diagnostic,
    scope,
    expanded,
    onToggle,
    onJump,
}: {
    result?: Inspection;
    diagnostic?: string;
    scope: ReplScope;
    expanded: ReadonlySet<string>;
    onToggle: (key: string) => void;
    onJump: (offset: number) => void;
}) {
    const { imports, prompt, prelude } = scope;
    return (
        <div className="types-sections">
            <section className="types-section" aria-label="Document">
                <h3 className="types-heading">Document</h3>
                {result?.items.length ? (
                    <InferredTypes
                        items={result.items}
                        throwProvenance={result.throwProvenance}
                        effectProvenance={result.effectProvenance}
                        expanded={expanded}
                        onToggle={onToggle}
                        onJump={onJump}
                    />
                ) : (
                    !diagnostic && (
                        <div className="empty-state">
                            Add a definition to see its inferred type.
                        </div>
                    )
                )}
            </section>
            {imports.length > 0 && (
                <section className="types-section" aria-label="Imports">
                    <h3 className="types-heading">Imports</h3>
                    <ScopeEntries entries={imports} />
                </section>
            )}
            {prompt.length > 0 && (
                <section className="types-section" aria-label="REPL">
                    <h3 className="types-heading">REPL</h3>
                    <ScopeEntries entries={prompt} />
                </section>
            )}
            <section className="types-section" aria-label="Prelude">
                <h3 className="types-heading">
                    Prelude · {prelude.types.length} types · {prelude.terms.length} terms
                </h3>
                <div className="types-scroll">
                    <ScopeEntries label="Types" entries={prelude.types} />
                    <ScopeEntries label="Terms" entries={prelude.terms} />
                </div>
            </section>
        </div>
    );
}
