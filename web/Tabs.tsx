import React from 'react';

export function Tabs<T extends string>({
    label,
    panel,
    views,
    view,
    setView,
}: {
    label: string;
    panel: string;
    views: readonly { id: T; label: string }[];
    view: T;
    setView: (view: T) => void;
}) {
    return (
        <div className="tabs" role="tablist" aria-label={label}>
            {views.map((tab, index) => (
                <button
                    key={tab.id}
                    id={`tab-${tab.id}`}
                    role="tab"
                    aria-selected={view === tab.id}
                    aria-controls={panel}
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
                            document.getElementById(`tab-${views[next].id}`)?.focus();
                        }
                    }}
                >
                    {tab.label}
                </button>
            ))}
        </div>
    );
}
