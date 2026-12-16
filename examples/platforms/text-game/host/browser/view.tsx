// The dedicated pane for `local:text-game`: one focusable monospace frame and a status line.
//
// This view owns the frame clock and the key buffer (design decisions 5, 7 and 8). The driver's
// own `key` timer and its single-ASCII `sendKey` stay untouched; a `frame` suspension reaches the
// view verbatim, and the view answers it with the browser key names since the last frame.
// It may import the playground's shared console UI; the contract itself is a type-only import,
// so the registries never load React.
import React from 'react';
import { ConsoleStatus } from '../../../../../web/console-view.tsx';
import { textGameKey, type TextGameKeyEvent } from './host.ts';
import { textGamePlatformReducer } from './state.ts';
import type {
    BrowserPlatformView,
    BrowserPlatformViewProps,
} from '../../../../../web/browser-platform-views.tsx';
import type { TextGamePlatformEvent, TextGamePlatformState } from './state.ts';
import type { ReplSuspensionToken } from '../../../../../web/repl-protocol.ts';

type PendingFrame = {
    token: ReplSuspensionToken;
    /** `0` means the frame ends at the first key. */
    milliseconds: number;
};

/** A hostile payload from an older worker still leaves the pane usable. */
function frameMilliseconds(payload: unknown): number {
    if (!payload || typeof payload !== 'object' || !('milliseconds' in payload)) return 0;
    const value = (payload as { milliseconds: unknown }).milliseconds;
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** Keys the browser must not use itself while the game has focus. */
const preventKeys = (key: string) => key === ' ' || key === 'Tab' || key.startsWith('Arrow');

export function TextGameView({
    state,
    status,
    suspension,
    send,
}: BrowserPlatformViewProps<TextGamePlatformState, TextGamePlatformEvent>) {
    const screen = React.useRef<HTMLPreElement>(null);
    const buffer = React.useRef<string[]>([]);
    const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
    const pending = React.useRef<PendingFrame>(undefined);
    // The driver's send is stable, but a ref keeps timer callbacks free of stale renders.
    const sendRef = React.useRef(send);
    sendRef.current = send;

    const frame = suspension?.kind === 'frame' ? suspension : undefined;
    const milliseconds = frame ? frameMilliseconds(frame.payload) : 0;
    const frameKey = frame ? `${frame.operation}:${frame.request}` : undefined;

    const clearTimer = React.useCallback(() => {
        if (timer.current !== undefined) clearTimeout(timer.current);
        timer.current = undefined;
    }, []);

    /** Answer the pending frame with everything buffered since the previous one. */
    const reply = React.useCallback(() => {
        const active = pending.current;
        if (!active) return;
        pending.current = undefined;
        clearTimer();
        const keys = buffer.current;
        buffer.current = [];
        sendRef.current(active.token, keys);
    }, [clearTimer]);

    // A frame suspension owns the deadline. A new request replaces the previous timer; keys that
    // arrived while the program ran stay buffered for this frame. The reply clears them.
    React.useEffect(() => {
        if (!frame || frameKey === undefined) return;
        const token = { operation: frame.operation, request: frame.request };
        pending.current = { token, milliseconds };
        if (milliseconds === 0) {
            // Event-driven: keys buffered while running already end this frame.
            if (buffer.current.length) reply();
        } else {
            timer.current = setTimeout(reply, milliseconds);
        }
        return () => {
            clearTimer();
            if (pending.current?.token.request === token.request) pending.current = undefined;
        };
        // The token key and deadline identify the request; `frame` object identity is incidental.
    }, [frameKey, milliseconds, reply, clearTimer]);

    const active = status === 'running' || status === 'suspended';
    // Stop, exit and unmount discard a frame that can no longer be answered.
    React.useEffect(() => {
        if (active) return;
        clearTimer();
        pending.current = undefined;
        buffer.current = [];
    }, [active, clearTimer]);
    React.useEffect(
        () => () => {
            clearTimer();
            pending.current = undefined;
            buffer.current = [];
        },
        [clearTimer],
    );

    return (
        <div className="platform-console">
            <ConsoleStatus
                status={status}
                exitStatus={state.exitStatus}
                label={status === 'suspended' ? 'Playing' : undefined}
            >
                {active && (
                    <button type="button" onClick={() => screen.current?.focus()}>
                        Focus game
                    </button>
                )}
            </ConsoleStatus>
            <pre
                ref={screen}
                className="console-output text-game-frame"
                aria-label="Game screen"
                data-platform-focus=""
                tabIndex={0}
                onKeyDown={(event) => {
                    if (!active || event.nativeEvent.isComposing) return;
                    // `textGameKey` drops modifier-only events and Ctrl/Alt/Meta chords.
                    const mapped = textGameKey(event as TextGameKeyEvent);
                    if (mapped === undefined) return;
                    if (preventKeys(mapped)) event.preventDefault();
                    event.stopPropagation();
                    // Auto-repeat is a new keydown every time, as the contract asks.
                    buffer.current.push(mapped);
                    // `fps == 0` has no timer: the first key ends the frame.
                    if (pending.current?.milliseconds === 0) reply();
                }}
            >
                {state.frame}
            </pre>
        </div>
    );
}

/** What the main-thread view registry registers for this package's manifest id. */
export const browserView: BrowserPlatformView<TextGamePlatformState, TextGamePlatformEvent> = {
    ...textGamePlatformReducer,
    label: 'Text game',
    View: TextGameView,
};
