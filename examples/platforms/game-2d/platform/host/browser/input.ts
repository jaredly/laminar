// Pure per-frame input buffering for the browser game-2d host. Physical keys and virtual keys
// (the platform-drawn touch buttons) are separate sources whose held keys are unioned into
// `keysDown`; press and release edges are emitted only when the union gains or loses a key.
import { createPointerTracker } from './pointer.ts';
import type { GameInput } from './state.ts';

export type MouseButton = 'left' | 'middle' | 'right';

const mouseButtons: readonly MouseButton[] = ['left', 'middle', 'right'];

export function mouseButtonFor(index: number): MouseButton | undefined {
    return mouseButtons[index];
}

export type GameInputBuffer = {
    mouseMove(x: number, y: number): void;
    mouseDown(button: MouseButton): void;
    mouseUp(button: MouseButton): void;
    wheel(deltaY: number): void;
    requestQuit(): void;
    keyDown(code: string, key: string): void;
    keyUp(code: string): void;
    virtualKeyDown(pointerId: number, key: string): void;
    virtualKeyUp(pointerId: number): void;
    virtualKeyCancel(pointerId: number): void;
    pointerDown(pointerId: number, pointerType: string, x: number, y: number): void;
    pointerMove(pointerId: number, pointerType: string, x: number, y: number): void;
    pointerUp(pointerId: number, pointerType: string, x?: number, y?: number): void;
    pointerCancel(pointerId: number, pointerType: string): void;
    clearTouches(): void;
    clear(): void;
    flush(): GameInput;
};

export function createGameInputBuffer(): GameInputBuffer {
    let x = 0;
    let y = 0;
    let wheelDelta = 0;
    let quitRequested = false;

    const physicalKeys = new Map<string, string>();
    const virtualPointers = new Map<number, string>();
    const buttons = new Set<MouseButton>();
    const pointers = createPointerTracker();

    let keysPressed: string[] = [];
    let keysReleased: string[] = [];
    let mousePressed: MouseButton[] = [];
    let mouseReleased: MouseButton[] = [];

    const holdsKey = (key: string): boolean => {
        for (const held of physicalKeys.values()) if (held === key) return true;
        for (const held of virtualPointers.values()) if (held === key) return true;
        return false;
    };

    const keysDown = (): string[] => {
        const keys: string[] = [];
        const seen = new Set<string>();
        for (const key of physicalKeys.values()) {
            if (seen.has(key)) continue;
            seen.add(key);
            keys.push(key);
        }
        for (const key of virtualPointers.values()) {
            if (seen.has(key)) continue;
            seen.add(key);
            keys.push(key);
        }
        return keys;
    };

    const releaseVirtualPointer = (pointerId: number) => {
        const key = virtualPointers.get(pointerId);
        if (key === undefined) return;
        virtualPointers.delete(pointerId);
        if (!holdsKey(key)) keysReleased.push(key);
    };

    return {
        mouseMove(nextX, nextY) {
            x = nextX;
            y = nextY;
        },
        mouseDown(button) {
            if (buttons.has(button)) return;
            buttons.add(button);
            mousePressed.push(button);
        },
        mouseUp(button) {
            if (!buttons.delete(button)) return;
            mouseReleased.push(button);
        },
        wheel(deltaY) {
            wheelDelta -= deltaY;
        },
        requestQuit() {
            quitRequested = true;
        },
        keyDown(code, key) {
            const previous = physicalKeys.get(code);
            if (previous !== undefined && previous !== key) {
                physicalKeys.delete(code);
                if (!holdsKey(previous)) keysReleased.push(previous);
            }
            // A repeated keydown for the code that is already held is an auto-repeat press.
            const repeat = previous === key;
            const active = holdsKey(key);
            physicalKeys.set(code, key);
            if (!active || repeat) keysPressed.push(key);
        },
        keyUp(code) {
            const key = physicalKeys.get(code);
            if (key === undefined) return;
            physicalKeys.delete(code);
            if (!holdsKey(key)) keysReleased.push(key);
        },
        virtualKeyDown(pointerId, key) {
            const previous = virtualPointers.get(pointerId);
            if (previous === key) return;
            if (previous !== undefined) {
                virtualPointers.delete(pointerId);
                if (!holdsKey(previous)) keysReleased.push(previous);
            }
            const active = holdsKey(key);
            virtualPointers.set(pointerId, key);
            if (!active) keysPressed.push(key);
        },
        virtualKeyUp: releaseVirtualPointer,
        virtualKeyCancel: releaseVirtualPointer,
        pointerDown(pointerId, pointerType, nextX, nextY) {
            pointers.pointerDown(pointerId, pointerType, nextX, nextY);
        },
        pointerMove(pointerId, pointerType, nextX, nextY) {
            pointers.pointerMove(pointerId, pointerType, nextX, nextY);
        },
        pointerUp(pointerId, pointerType, nextX, nextY) {
            pointers.pointerUp(pointerId, pointerType, nextX, nextY);
        },
        pointerCancel(pointerId, pointerType) {
            pointers.pointerCancel(pointerId, pointerType);
        },
        clearTouches() {
            pointers.clear();
        },
        clear() {
            const heldKeys = keysDown();
            physicalKeys.clear();
            virtualPointers.clear();
            for (const key of heldKeys) keysReleased.push(key);
            const heldButtons = [...buttons];
            buttons.clear();
            for (const button of heldButtons) mouseReleased.push(button);
            pointers.clear();
        },
        flush() {
            const touches = pointers.flush();
            const input: GameInput = {
                mouseX: x,
                mouseY: y,
                mouseDown: [...buttons],
                mousePressed,
                mouseReleased,
                keysDown: keysDown(),
                keysPressed,
                keysReleased,
                touchesDown: touches.touchesDown,
                touchesPressed: touches.touchesPressed,
                touchesReleased: touches.touchesReleased,
                wheel: wheelDelta,
                quit: quitRequested,
            };
            keysPressed = [];
            keysReleased = [];
            mousePressed = [];
            mouseReleased = [];
            wheelDelta = 0;
            quitRequested = false;
            return input;
        },
    };
}

const compactLabels: Readonly<Record<string, string>> = {
    ' ': 'Space',
    ArrowUp: '▲',
    ArrowDown: '▼',
    ArrowLeft: '◀',
    ArrowRight: '▶',
};

export function compactKeyLabel(key: string): string {
    return compactLabels[key] ?? key;
}

export function keyAccessibleName(key: string): string {
    return key === ' ' ? 'Space' : key;
}
