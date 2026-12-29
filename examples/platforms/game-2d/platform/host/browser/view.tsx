import React from 'react';
import type {
    BrowserPlatformView,
    BrowserPlatformViewProps,
} from '@/web/browser-platform-views.tsx';
import { ConsoleStatus } from '@/web/console-view.tsx';
import { paintFrame } from './canvas.ts';
import { gamePlatformReducer, type GameEvent, type GameInput, type GameState } from './state.ts';

const mouseButtons = ['left', 'middle', 'right'];
const suppressDefault = (key: string) => key === ' ' || key.startsWith('Arrow');

function newInput() {
    return {
        x: 0,
        y: 0,
        wheel: 0,
        quit: false,
        keys: new Map<string, string>(),
        buttons: new Set<string>(),
        keysPressed: [] as string[],
        keysReleased: [] as string[],
        mousePressed: [] as string[],
        mouseReleased: [] as string[],
    };
}

function GameView({
    state,
    status,
    operation,
    suspension,
    send,
}: BrowserPlatformViewProps<GameState, GameEvent>) {
    const canvas = React.useRef<HTMLCanvasElement>(null);
    const input = React.useRef(newInput());
    const lastReply = React.useRef<number>(undefined);
    const { config, commands } = state;
    const active = status === 'running' || status === 'suspended';
    const frame = suspension?.kind === 'frame' ? suspension : undefined;
    const frameOperation = frame?.operation;
    const request = frame?.request;
    const fps = config?.fps;

    React.useLayoutEffect(() => {
        const ctx = canvas.current?.getContext('2d', { alpha: false });
        if (ctx) paintFrame(ctx, commands ?? []);
    }, [config, commands]);

    React.useLayoutEffect(() => {
        input.current = newInput();
        lastReply.current = undefined;
    }, [operation, active]);

    React.useEffect(() => {
        if (!active || frameOperation === undefined || request === undefined || fps === undefined)
            return;
        const reply = () => {
            lastReply.current = performance.now();
            const buffered = input.current;
            const frameInput: GameInput = {
                mouseX: buffered.x,
                mouseY: buffered.y,
                mouseDown: [...buffered.buttons],
                mousePressed: buffered.mousePressed,
                mouseReleased: buffered.mouseReleased,
                keysDown: [...new Set(buffered.keys.values())],
                keysPressed: buffered.keysPressed,
                keysReleased: buffered.keysReleased,
                wheel: buffered.wheel,
                quit: buffered.quit,
            };
            buffered.mousePressed = [];
            buffered.mouseReleased = [];
            buffered.keysPressed = [];
            buffered.keysReleased = [];
            buffered.wheel = 0;
            buffered.quit = false;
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
        input.current.keys.clear();
        input.current.buttons.clear();
    };

    React.useEffect(() => {
        const screen = canvas.current;
        if (!active || !screen) return;
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            input.current.wheel -= event.deltaY;
        };
        const releaseMouse = (event: MouseEvent) => {
            const button = mouseButtons[event.button];
            if (!input.current.buttons.delete(button)) return;
            input.current.mouseReleased.push(button);
        };
        screen.addEventListener('wheel', wheel, { passive: false });
        window.addEventListener('mouseup', releaseMouse);
        window.addEventListener('blur', clearHeld);
        return () => {
            screen.removeEventListener('wheel', wheel);
            window.removeEventListener('mouseup', releaseMouse);
            window.removeEventListener('blur', clearHeld);
        };
    }, [active, config]);

    const updateMouse = (event: React.MouseEvent<HTMLCanvasElement>) => {
        const screen = event.currentTarget;
        const rect = screen.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        input.current.x = ((event.clientX - rect.left) * screen.width) / rect.width;
        input.current.y = ((event.clientY - rect.top) * screen.height) / rect.height;
    };

    return (
        <div className="platform-console">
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
                                input.current.quit = true;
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
                    }}
                    tabIndex={0}
                    aria-label={config.title ? `${config.title} game screen` : 'Game screen'}
                    data-platform-focus=""
                    onBlur={clearHeld}
                    onContextMenu={(event) => {
                        if (active) event.preventDefault();
                    }}
                    onMouseMove={(event) => {
                        if (active) updateMouse(event);
                    }}
                    onMouseUp={(event) => {
                        if (active) updateMouse(event);
                    }}
                    onMouseDown={(event) => {
                        if (!active) return;
                        event.currentTarget.focus({ preventScroll: true });
                        updateMouse(event);
                        const button = mouseButtons[event.button];
                        if (!button) return;
                        input.current.buttons.add(button);
                        input.current.mousePressed.push(button);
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
                        input.current.keys.set(event.code || event.key, event.key);
                        input.current.keysPressed.push(event.key);
                    }}
                    onKeyUp={(event) => {
                        if (!active || event.nativeEvent.isComposing) return;
                        if (suppressDefault(event.key)) event.preventDefault();
                        event.stopPropagation();
                        const code = event.code || event.key;
                        input.current.keysReleased.push(input.current.keys.get(code) ?? event.key);
                        input.current.keys.delete(code);
                    }}
                />
            )}
        </div>
    );
}

export const browserView: BrowserPlatformView<GameState, GameEvent> = {
    ...gamePlatformReducer,
    label: '2D game',
    View: GameView,
};
