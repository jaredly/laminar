import React from 'react';
import type { Backend } from './backends.ts';
import { InferredTypes } from './InferredTypes.tsx';
import type { Inspection } from './inspect.ts';
import { Tabs } from './Tabs.tsx';

const compilerViews = ['code', 'types', 'ir'] as const;
export type CompilerView = (typeof compilerViews)[number];

type IrView = 'concrete' | 'linear' | 'optimized' | 'typed';
const irViews: readonly { id: IrView; label: string }[] = [
    { id: 'concrete', label: 'Concrete IR' },
    { id: 'linear', label: 'Linear IR' },
    { id: 'optimized', label: 'Optimized IR' },
    { id: 'typed', label: 'Typed IR' },
];
const descriptions = {
    types: 'Inferred types of top-level definitions',
    typed: 'Generic, typed IR',
    optimized: 'Verified generic optimization IR',
    linear: 'Target-independent linear IR · pure mode',
    concrete: 'Specialized, target-specific IR',
    code: 'Emitted source · no native build required',
};

export function CompilerPane({
    view,
    backend,
    result,
    pending,
    dualMode,
    onJump,
}: {
    view?: CompilerView;
    backend: Backend;
    result?: Inspection;
    pending: boolean;
    dualMode: boolean;
    onJump: (offset: number) => void;
}) {
    const [ir, setIr] = React.useState<IrView>('typed');
    const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set());
    const output = view === 'ir' ? ir : view;
    const text = output && output !== 'types' ? result?.[output] : undefined;
    // Deferred type errors come with output, so the linear view shows them beside its own.
    const diagnostic =
        output === 'linear' && result?.typed
            ? [result.error, result.linearError].filter(Boolean).join('\n\n') || undefined
            : result?.error;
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
                        <div className="lower-tabs">
                            <Tabs
                                label="IR views"
                                panel="ir-view"
                                views={irViews}
                                view={ir}
                                setView={setIr}
                            />
                        </div>
                    )}
                    <div
                        className="compiler-content"
                        id={view === 'ir' ? 'ir-view' : undefined}
                        role={view === 'ir' ? 'tabpanel' : undefined}
                        aria-labelledby={view === 'ir' ? `tab-${ir}` : undefined}
                        tabIndex={0}
                        aria-busy={pending}
                    >
                        {pending ? (
                            <div className="empty-state">Compiling…</div>
                        ) : (
                            <>
                                {diagnostic && (
                                    <pre className="diagnostic" role="alert">
                                        {diagnostic}
                                    </pre>
                                )}
                                {referenceCode ? (
                                    <div className="empty-state">
                                        The Reference interpreter evaluates the program directly and
                                        does not generate source.
                                    </div>
                                ) : view === 'types' ? (
                                    result?.items.length ? (
                                        <InferredTypes
                                            items={result.items}
                                            throwProvenance={result.throwProvenance}
                                            effectProvenance={result.effectProvenance}
                                            expanded={expanded}
                                            onToggle={(key) =>
                                                setExpanded((current) => {
                                                    const next = new Set(current);
                                                    if (!next.delete(key)) next.add(key);
                                                    return next;
                                                })
                                            }
                                            onJump={onJump}
                                        />
                                    ) : (
                                        !diagnostic && (
                                            <div className="empty-state">
                                                Add a definition to see its inferred type.
                                            </div>
                                        )
                                    )
                                ) : text ? (
                                    <pre className="generated-code">{text}</pre>
                                ) : (
                                    !diagnostic && (
                                        <div className="empty-state">
                                            {output === 'linear' && dualMode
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
