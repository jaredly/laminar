import React from 'react';
import './platform-pane.css';

const storageKey = 'laminar.playground.platform-pane';
const minimum = 25;
const maximum = 75;
const clamp = (size: number) => Math.min(maximum, Math.max(minimum, size));

/** The side of the split that is folded away, if either. */
type Collapsed = 'none' | 'repl' | 'platform';
type SplitPreference = { collapsed: Collapsed; size: number };

function loadPreference(): SplitPreference {
    const fallback: SplitPreference = { collapsed: 'none', size: 54 };
    try {
        const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
        if (
            stored &&
            ['none', 'repl', 'platform'].includes(stored.collapsed) &&
            Number.isFinite(stored.size)
        ) {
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
    only,
    onShow,
}: {
    ref: React.Ref<PlatformPaneHandle>;
    children: React.ReactNode;
    platform?: React.ReactNode;
    label: string;
    visible: boolean;
    /** The identity of an explicit run's input handoff. Automatic runs omit it. */
    focusOn?: string;
    /** A small screen shows one side at a time, overriding the split preference. */
    only?: 'repl' | 'platform';
    /** The platform was asked to take focus, so a single-side layout has to show it. */
    onShow?: () => void;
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
    const { size } = preference;
    // Without a platform there is nothing to give the room to.
    const collapsed: Collapsed =
        platform == null
            ? 'none'
            : only
              ? only === 'repl'
                  ? 'platform'
                  : 'repl'
              : preference.collapsed;
    const platformHidden = collapsed === 'platform';
    const replHidden = collapsed === 'repl';

    React.useEffect(() => {
        try {
            localStorage.setItem(storageKey, JSON.stringify(preference));
        } catch {
            // Resizing and collapsing still work for this visit.
        }
    }, [preference]);

    const showAndFocus = React.useCallback(() => {
        setPreference((previous) =>
            previous.collapsed === 'platform' ? { ...previous, collapsed: 'none' } : previous,
        );
        onShow?.();
        requestFocus();
    }, [onShow]);
    React.useImperativeHandle(ref, () => ({ focus: showAndFocus }), [showAndFocus]);

    React.useLayoutEffect(() => {
        if (!focusOn || lastHandoff.current === focusOn) return;
        lastHandoff.current = focusOn;
        if (visible) showAndFocus();
    }, [focusOn, visible, showAndFocus]);
    React.useLayoutEffect(() => {
        if (appliedFocus.current === focusRequest) return;
        appliedFocus.current = focusRequest;
        if (!visible || platformHidden) return;
        const target = content.current?.querySelector<HTMLElement>('[data-platform-focus]');
        (target ?? toggle.current)?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [visible, platformHidden, focusRequest]);

    const resize = (next: number) => setPreference({ collapsed: 'none', size: clamp(next) });
    const collapse = (next: Collapsed) =>
        setPreference((previous) => ({ ...previous, collapsed: next }));

    return (
        <div className="platform-split" ref={split}>
            <div className="platform-split-repl" hidden={replHidden}>
                {children}
            </div>
            {platform != null && (
                <>
                    <div
                        className="platform-separator"
                        role="separator"
                        hidden={only !== undefined}
                        tabIndex={0}
                        aria-label={`${label} pane height`}
                        aria-orientation="horizontal"
                        aria-controls={paneId}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={platformHidden ? 0 : replHidden ? 100 : Math.round(size)}
                        aria-valuetext={
                            platformHidden
                                ? 'Collapsed'
                                : replHidden
                                  ? 'REPL collapsed'
                                  : `${Math.round(size)}%`
                        }
                        onKeyDown={(event) => {
                            if (event.altKey || event.ctrlKey || event.metaKey) return;
                            switch (event.key) {
                                case 'ArrowUp':
                                    if (replHidden) break;
                                    if (platformHidden) resize(size);
                                    else if (size >= maximum) collapse('repl');
                                    else resize(size + 5);
                                    break;
                                case 'ArrowDown':
                                    if (platformHidden) break;
                                    if (replHidden) resize(maximum);
                                    else if (size <= minimum) collapse('platform');
                                    else resize(size - 5);
                                    break;
                                case 'Home':
                                    collapse('platform');
                                    break;
                                case 'End':
                                    collapse('repl');
                                    break;
                                case 'Enter':
                                    collapse(collapsed === 'none' ? 'platform' : 'none');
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
                                size: platformHidden ? 0 : replHidden ? 100 : size,
                                height,
                            };
                        }}
                        onPointerMove={(event) => {
                            const start = drag.current;
                            if (start?.pointer !== event.pointerId) return;
                            const next =
                                start.size + ((start.y - event.clientY) * 100) / start.height;
                            if (next <= 0) collapse('platform');
                            // Dragging well past the largest split folds the REPL away.
                            else if (next >= (maximum + 100) / 2) collapse('repl');
                            else resize(next);
                        }}
                        onLostPointerCapture={() => {
                            drag.current = undefined;
                        }}
                    />
                    <section
                        className={`platform-pane${replHidden ? ' fill' : ''}`}
                        id={paneId}
                        aria-label={`${label} platform`}
                        hidden={only === 'repl'}
                        style={collapsed === 'none' ? { flexBasis: `${size}%` } : undefined}
                    >
                        <header className="platform-heading" hidden={only !== undefined}>
                            <h2>{label}</h2>
                            <div className="platform-heading-actions">
                                {!platformHidden && (
                                    <button
                                        type="button"
                                        aria-expanded={!replHidden}
                                        onClick={() => collapse(replHidden ? 'none' : 'repl')}
                                    >
                                        {replHidden ? 'Show REPL' : 'Hide REPL'}
                                    </button>
                                )}
                                <button
                                    ref={toggle}
                                    type="button"
                                    aria-expanded={!platformHidden}
                                    aria-controls={contentId}
                                    onClick={() => collapse(platformHidden ? 'none' : 'platform')}
                                >
                                    {platformHidden ? 'Show platform' : 'Hide platform'}
                                </button>
                            </div>
                        </header>
                        <div
                            ref={content}
                            className="platform-content"
                            id={contentId}
                            hidden={platformHidden}
                        >
                            {platform}
                        </div>
                    </section>
                </>
            )}
        </div>
    );
}
