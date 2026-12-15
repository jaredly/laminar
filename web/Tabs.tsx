import React from 'react';

export function Tabs<T extends string>({
    label,
    panel,
    views,
    view,
    setView,
}: {
    label: string;
    panel: string | ((view: T) => string);
    views: readonly { id: T; label: string; disabledReason?: string; describedBy?: string }[];
    view: T;
    setView: (view: T) => void;
}) {
    const enabled = views.filter((tab) => !tab.disabledReason);
    return (
        <div className="tabs" role="tablist" aria-label={label}>
            {views.map((tab) => (
                <button
                    type="button"
                    key={tab.id}
                    id={`tab-${tab.id}`}
                    role="tab"
                    aria-selected={view === tab.id}
                    aria-controls={typeof panel === 'string' ? panel : panel(tab.id)}
                    aria-disabled={tab.disabledReason ? true : undefined}
                    aria-describedby={tab.describedBy}
                    title={tab.disabledReason}
                    disabled={!!tab.disabledReason}
                    tabIndex={view === tab.id ? 0 : -1}
                    onClick={() => setView(tab.id)}
                    onKeyDown={(event) => {
                        const index = enabled.indexOf(tab);
                        const next =
                            event.key === 'ArrowRight'
                                ? (index + 1) % enabled.length
                                : event.key === 'ArrowLeft'
                                  ? (index + enabled.length - 1) % enabled.length
                                  : event.key === 'Home'
                                    ? 0
                                    : event.key === 'End'
                                      ? enabled.length - 1
                                      : -1;
                        const nextTab = enabled[next];
                        if (nextTab) {
                            event.preventDefault();
                            setView(nextTab.id);
                            document.getElementById(`tab-${nextTab.id}`)?.focus();
                        }
                    }}
                >
                    {tab.label}
                </button>
            ))}
        </div>
    );
}
