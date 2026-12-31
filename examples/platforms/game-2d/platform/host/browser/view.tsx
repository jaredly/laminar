import React from 'react';
import type {
    BrowserPlatformView,
    BrowserPlatformViewProps,
} from '@/web/browser-platform-views.tsx';
import { ConsoleStatus } from '@/web/console-view.tsx';
import { paintFrame } from './canvas.ts';
import {
    compactKeyLabel,
    createGameInputBuffer,
    keyAccessibleName,
    mouseButtonFor,
} from './input.ts';
import { isTouchPointer, logicalCanvasPoint } from './pointer.ts';
import { gamePlatformReducer, type GameEvent, type GameState } from './state.ts';

const suppressDefault = (key: string) => key === ' ' || key.startsWith('Arrow');
const coarsePointerQuery = '(pointer: coarse), (any-pointer: coarse)';

function touchGeneratedMouse(event: React.MouseEvent): boolean {
    const source = (
        event.nativeEvent as MouseEvent & {
            sourceCapabilities?: { firesTouchEvents?: boolean };
        }
    ).sourceCapabilities;
    return source?.firesTouchEvents === true;
}

function initialCoarsePointer(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(coarsePointerQuery).matches;
}

function GameView({
    state,
    status,
    operation,
    suspension,
    send,
}: BrowserPlatformViewProps<GameState, GameEvent>) {
    const canvas = React.useRef<HTMLCanvasElement>(null);
    const input = React.useRef(createGameInputBuffer());
    const lastReply = React.useRef<number>(undefined);
    const [coarsePointer, setCoarsePointer] = React.useState(initialCoarsePointer);
    const [touchSeen, setTouchSeen] = React.useState(false);
    const { config, commands } = state;
    const active = status === 'running' || status === 'suspended';
    const frame = suspension?.kind === 'frame' ? suspension : undefined;
    const frameOperation = frame?.operation;
    const request = frame?.request;
    const fps = config?.fps;
    const touchKeys = config?.touch.tag === 'Keys' ? config.touch.items[0] : undefined;
    const keysMode = touchKeys !== undefined;
    const nativeMode = config?.touch.tag === 'Native';
    const showTouchControls =
        touchKeys !== undefined && touchKeys.length > 0 && (coarsePointer || touchSeen);

    React.useLayoutEffect(() => {
        const ctx = canvas.current?.getContext('2d', { alpha: false });
        if (ctx) paintFrame(ctx, commands ?? []);
    }, [config, commands]);

    React.useLayoutEffect(() => {
        const buffer = createGameInputBuffer();
        input.current = buffer;
        lastReply.current = undefined;
        return () => {
            buffer.clear();
        };
    }, [operation, active]);

    React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const query = window.matchMedia(coarsePointerQuery);
        const update = () => setCoarsePointer(query.matches);
        update();
        if (typeof query.addEventListener === 'function') {
            query.addEventListener('change', update);
            return () => query.removeEventListener('change', update);
        }
        query.addListener(update);
        return () => query.removeListener(update);
    }, []);

    React.useEffect(() => {
        if (!active || frameOperation === undefined || request === undefined || fps === undefined)
            return;
        const reply = () => {
            lastReply.current = performance.now();
            const frameInput = input.current.flush();
            send({ operation: frameOperation, request }, frameInput);
        };
        if (fps === 0) {
            const id = requestAnimationFrame(reply);
            return () => cancelAnimationFrame(id);
        }
        const now = performance.now();
        const id = window.setTimeout(
            reply,
            Math.max(0, (lastReply.current ?? now) + 1000 / fps - now),
        );
        return () => window.clearTimeout(id);
    }, [active, frameOperation, request, fps, send]);

    const clearHeld = () => {
        input.current.clear();
    };

    React.useEffect(() => {
        const screen = canvas.current;
        if (!active || !screen) return;
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            input.current.wheel(event.deltaY);
        };
        const releaseMouse = (event: MouseEvent) => {
            const button = mouseButtonFor(event.button);
            if (button) input.current.mouseUp(button);
        };
        const clearHidden = () => {
            if (document.visibilityState === 'hidden') clearHeld();
        };
        screen.addEventListener('wheel', wheel, { passive: false });
        window.addEventListener('mouseup', releaseMouse);
        window.addEventListener('blur', clearHeld);
        document.addEventListener('visibilitychange', clearHidden);
        return () => {
            screen.removeEventListener('wheel', wheel);
            window.removeEventListener('mouseup', releaseMouse);
            window.removeEventListener('blur', clearHeld);
            document.removeEventListener('visibilitychange', clearHidden);
        };
    }, [active, config]);

    React.useEffect(() => {
        const screen = canvas.current;
        if (!keysMode || !screen) return;
        const ignorePointer = (event: PointerEvent) => {
            if (isTouchPointer(event.pointerType)) event.preventDefault();
        };
        const ignoreTouch = (event: TouchEvent) => {
            event.preventDefault();
        };
        screen.addEventListener('pointerdown', ignorePointer, { passive: false });
        screen.addEventListener('touchstart', ignoreTouch, { passive: false });
        screen.addEventListener('touchmove', ignoreTouch, { passive: false });
        return () => {
            screen.removeEventListener('pointerdown', ignorePointer);
            screen.removeEventListener('touchstart', ignoreTouch);
            screen.removeEventListener('touchmove', ignoreTouch);
        };
    }, [keysMode, config]);

    React.useEffect(() => {
        const screen = canvas.current;
        if (!nativeMode || !active || !screen) return;
        const pointFor = (event: PointerEvent) => {
            const rect = screen.getBoundingClientRect();
            return logicalCanvasPoint(
                event.clientX,
                event.clientY,
                rect,
                screen.width,
                screen.height,
            );
        };
        const onPointerDown = (event: PointerEvent) => {
            if (!isTouchPointer(event.pointerType)) return;
            event.preventDefault();
            try {
                screen.setPointerCapture(event.pointerId);
            } catch {
                // A synthetic or already-ended pointer has no capture to take.
            }
            const point = pointFor(event);
            if (!point) return;
            input.current.pointerDown(event.pointerId, event.pointerType, point.x, point.y);
            screen.focus({ preventScroll: true });
        };
        const onPointerMove = (event: PointerEvent) => {
            if (!isTouchPointer(event.pointerType)) return;
            event.preventDefault();
            const point = pointFor(event);
            if (!point) return;
            input.current.pointerMove(event.pointerId, event.pointerType, point.x, point.y);
        };
        const onPointerUp = (event: PointerEvent) => {
            if (!isTouchPointer(event.pointerType)) return;
            event.preventDefault();
            const point = pointFor(event);
            if (point)
                input.current.pointerUp(event.pointerId, event.pointerType, point.x, point.y);
            else input.current.pointerUp(event.pointerId, event.pointerType);
            try {
                screen.releasePointerCapture(event.pointerId);
            } catch {
                // A synthetic or already-ended pointer has no capture to release.
            }
        };
        const onPointerCancel = (event: PointerEvent) => {
            if (!isTouchPointer(event.pointerType)) return;
            event.preventDefault();
            input.current.pointerCancel(event.pointerId, event.pointerType);
        };
        const onLostPointerCapture = (event: PointerEvent) => {
            if (!isTouchPointer(event.pointerType)) return;
            input.current.pointerCancel(event.pointerId, event.pointerType);
        };
        const onTouch = (event: TouchEvent) => {
            event.preventDefault();
        };
        screen.addEventListener('pointerdown', onPointerDown, { passive: false });
        screen.addEventListener('pointermove', onPointerMove, { passive: false });
        screen.addEventListener('pointerup', onPointerUp, { passive: false });
        screen.addEventListener('pointercancel', onPointerCancel, { passive: false });
        screen.addEventListener('lostpointercapture', onLostPointerCapture);
        screen.addEventListener('touchstart', onTouch, { passive: false });
        screen.addEventListener('touchmove', onTouch, { passive: false });
        return () => {
            screen.removeEventListener('pointerdown', onPointerDown);
            screen.removeEventListener('pointermove', onPointerMove);
            screen.removeEventListener('pointerup', onPointerUp);
            screen.removeEventListener('pointercancel', onPointerCancel);
            screen.removeEventListener('lostpointercapture', onLostPointerCapture);
            screen.removeEventListener('touchstart', onTouch);
            screen.removeEventListener('touchmove', onTouch);
            input.current.clearTouches();
        };
    }, [nativeMode, active, config]);

    const revealFromPointer = (event: React.PointerEvent) => {
        if (isTouchPointer(event.pointerType)) setTouchSeen(true);
    };

    const pressTouchKey = (event: React.PointerEvent<HTMLButtonElement>, key: string) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (!active) return;
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // A synthetic or already-ended pointer has no capture to take.
        }
        input.current.virtualKeyDown(event.pointerId, key);
    };

    const releaseTouchKey = (event: React.PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        input.current.virtualKeyUp(event.pointerId);
    };

    const updateMouse = (event: React.MouseEvent<HTMLCanvasElement>) => {
        const screen = event.currentTarget;
        const point = logicalCanvasPoint(
            event.clientX,
            event.clientY,
            screen.getBoundingClientRect(),
            screen.width,
            screen.height,
        );
        if (!point) return;
        input.current.mouseMove(point.x, point.y);
    };

    return (
        <div
            className="platform-console"
            onPointerDownCapture={revealFromPointer}
            onPointerMoveCapture={revealFromPointer}
        >
            <ConsoleStatus
                status={status}
                exitStatus={state.exitStatus}
                label={status === 'suspended' ? 'Playing' : undefined}
            >
                {config?.title}
                {active && config && (
                    <>
                        <button type="button" onClick={() => canvas.current?.focus()}>
                            Focus game
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                input.current.requestQuit();
                            }}
                        >
                            Close game
                        </button>
                    </>
                )}
            </ConsoleStatus>
            {config && (
                <canvas
                    ref={canvas}
                    width={config.width}
                    height={config.height}
                    style={{
                        display: 'block',
                        alignSelf: 'center',
                        maxWidth: '100%',
                        height: 'auto',
                        flexShrink: 0,
                        touchAction: keysMode || nativeMode ? 'none' : undefined,
                        userSelect: keysMode || nativeMode ? 'none' : undefined,
                    }}
                    tabIndex={0}
                    aria-label={config.title ? `${config.title} game screen` : 'Game screen'}
                    data-platform-focus=""
                    onBlur={clearHeld}
                    onContextMenu={(event) => {
                        if (active) event.preventDefault();
                    }}
                    onMouseMove={(event) => {
                        if (active && !touchGeneratedMouse(event)) updateMouse(event);
                    }}
                    onMouseUp={(event) => {
                        if (active && !touchGeneratedMouse(event)) updateMouse(event);
                    }}
                    onMouseDown={(event) => {
                        if (!active || touchGeneratedMouse(event)) return;
                        event.currentTarget.focus({ preventScroll: true });
                        updateMouse(event);
                        const button = mouseButtonFor(event.button);
                        if (!button) return;
                        input.current.mouseDown(button);
                    }}
                    onKeyDown={(event) => {
                        if (
                            !active ||
                            event.nativeEvent.isComposing ||
                            event.metaKey ||
                            event.ctrlKey
                        )
                            return;
                        if (suppressDefault(event.key)) event.preventDefault();
                        event.stopPropagation();
                        input.current.keyDown(event.code || event.key, event.key);
                    }}
                    onKeyUp={(event) => {
                        if (!active || event.nativeEvent.isComposing) return;
                        if (suppressDefault(event.key)) event.preventDefault();
                        event.stopPropagation();
                        input.current.keyUp(event.code || event.key);
                    }}
                />
            )}
            {config && showTouchControls && touchKeys && (
                <div className="game-touch-controls" role="group" aria-label="Touch controls">
                    {touchKeys.map((key, index) => (
                        <button
                            key={`${index}:${key}`}
                            type="button"
                            disabled={!active}
                            aria-label={keyAccessibleName(key)}
                            title={keyAccessibleName(key)}
                            data-game-key={key}
                            onPointerDown={(event) => pressTouchKey(event, key)}
                            onPointerUp={releaseTouchKey}
                            onPointerCancel={releaseTouchKey}
                            onLostPointerCapture={(event) => {
                                input.current.virtualKeyUp(event.pointerId);
                            }}
                            onClick={(event) => event.preventDefault()}
                        >
                            {compactKeyLabel(key)}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

export const browserView: BrowserPlatformView<GameState, GameEvent> = {
    ...gamePlatformReducer,
    label: '2D game',
    View: GameView,
};
