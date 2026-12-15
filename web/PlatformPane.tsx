import React from 'react';
import './platform-pane.css';

const storageKey = 'laminar.playground.platform-pane';
const minimum = 25;
const maximum = 75;
const clamp = (size: number) => Math.min(maximum, Math.max(minimum, size));

type SplitPreference = { collapsed: boolean; size: number };

function loadPreference(): SplitPreference {
    const fallback = { collapsed: false, size: 54 };
    try {
        const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
        if (stored && typeof stored.collapsed === 'boolean' && Number.isFinite(stored.size)) {
            return { collapsed: stored.collapsed, size: clamp(stored.size) };
        }
    } catch {
        // The playground also works when storage is disabled or the saved preference is invalid.
    }
    return fallback;
}

export type PlatformPaneHandle = { focus: () => void };

/** A vertical split whose contents stay mounted while collapsed or hidden by a workspace tab. */
export function PlatformPane({
    ref,
    children,
    platform,
    label,
    visible,
    focusOn,
}: {
    ref: React.Ref<PlatformPaneHandle>;
    children: React.ReactNode;
    platform?: React.ReactNode;
    label: string;
    visible: boolean;
    /** The identity of an explicit run's input handoff. Automatic runs omit it. */
    focusOn?: string;
}) {
    const [preference, setPreference] = React.useState(loadPreference);
    const [focusRequest, requestFocus] = React.useReducer((request: number) => request + 1, 0);
    const appliedFocus = React.useRef(0);
    const lastHandoff = React.useRef<string>(undefined);
    const split = React.useRef<HTMLDivElement>(null);
    const content = React.useRef<HTMLDivElement>(null);
    const toggle = React.useRef<HTMLButtonElement>(null);
    const drag = React.useRef<{ pointer: number; y: number; size: number; height: number }>(
        undefined,
    );
    const paneId = React.useId();
    const contentId = React.useId();
    const { collapsed, size } = preference;

    React.useEffect(() => {
        try {
            localStorage.setItem(storageKey, JSON.stringify(preference));
        } catch {
            // Resizing and collapsing still work for this visit.
        }
    }, [preference]);

    const showAndFocus = React.useCallback(() => {
        setPreference((previous) =>
            previous.collapsed ? { ...previous, collapsed: false } : previous,
        );
        requestFocus();
    }, []);
    React.useImperativeHandle(ref, () => ({ focus: showAndFocus }), [showAndFocus]);

    React.useLayoutEffect(() => {
        if (!focusOn || lastHandoff.current === focusOn) return;
        lastHandoff.current = focusOn;
        if (visible) showAndFocus();
    }, [focusOn, visible, showAndFocus]);
    React.useLayoutEffect(() => {
        if (appliedFocus.current === focusRequest) return;
        appliedFocus.current = focusRequest;
        if (!visible || collapsed) return;
        const target = content.current?.querySelector<HTMLElement>('[data-platform-focus]');
        (target ?? toggle.current)?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [visible, collapsed, focusRequest]);

    const resize = (next: number) => setPreference({ collapsed: false, size: clamp(next) });
    const collapse = (next: boolean) =>
        setPreference((previous) => ({ ...previous, collapsed: next }));

    return (
        <div className="platform-split" ref={split}>
            <div className="platform-split-repl">{children}</div>
            {platform != null && (
                <>
                    <div
                        className="platform-separator"
                        role="separator"
                        tabIndex={0}
                        aria-label={`${label} pane height`}
                        aria-orientation="horizontal"
                        aria-controls={paneId}
                        aria-valuemin={0}
                        aria-valuemax={maximum}
                        aria-valuenow={collapsed ? 0 : Math.round(size)}
                        aria-valuetext={collapsed ? 'Collapsed' : `${Math.round(size)}%`}
                        onKeyDown={(event) => {
                            if (event.altKey || event.ctrlKey || event.metaKey) return;
                            switch (event.key) {
                                case 'ArrowUp':
                                    resize(collapsed ? size : size + 5);
                                    break;
                                case 'ArrowDown':
                                    if (collapsed) break;
                                    if (size <= minimum) collapse(true);
                                    else resize(size - 5);
                                    break;
                                case 'Home':
                                    collapse(true);
                                    break;
                                case 'End':
                                    resize(maximum);
                                    break;
                                case 'Enter':
                                    collapse(!collapsed);
                                    break;
                                default:
                                    return;
                            }
                            event.preventDefault();
                        }}
                        onPointerDown={(event) => {
                            if (event.button !== 0 || drag.current) return;
                            const height = split.current?.clientHeight;
                            if (!height) return;
                            event.currentTarget.focus({ preventScroll: true });
                            event.currentTarget.setPointerCapture(event.pointerId);
                            drag.current = {
                                pointer: event.pointerId,
                                y: event.clientY,
                                size: collapsed ? 0 : size,
                                height,
                            };
                        }}
                        onPointerMove={(event) => {
                            const start = drag.current;
                            if (start?.pointer !== event.pointerId) return;
                            const next =
                                start.size + ((start.y - event.clientY) * 100) / start.height;
                            if (next <= 0) collapse(true);
                            else resize(next);
                        }}
                        onLostPointerCapture={() => {
                            drag.current = undefined;
                        }}
                    />
                    <section
                        className="platform-pane"
                        id={paneId}
                        aria-label={`${label} platform`}
                        style={collapsed ? undefined : { flexBasis: `${size}%` }}
                    >
                        <header className="platform-heading">
                            <h2>{label}</h2>
                            <button
                                ref={toggle}
                                type="button"
                                aria-expanded={!collapsed}
                                aria-controls={contentId}
                                onClick={() => collapse(!collapsed)}
                            >
                                {collapsed ? 'Show platform' : 'Hide platform'}
                            </button>
                        </header>
                        <div
                            ref={content}
                            className="platform-content"
                            id={contentId}
                            hidden={collapsed}
                        >
                            {platform}
                        </div>
                    </section>
                </>
            )}
        </div>
    );
}
