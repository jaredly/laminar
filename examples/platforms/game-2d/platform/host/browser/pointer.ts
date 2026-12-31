// Pure touch/pen pointer tracking for the browser game-2d host. Mouse pointers stay on the
// existing mouse path. The tracker converts positions through the shared logical-canvas helper,
// keeps active contacts by stable pointer id, and buffers press/release edges until a frame
// consumes them.
import type { Touch } from './state.ts';

export type Point = { x: number; y: number };
export type CanvasRect = { left: number; top: number; width: number; height: number };
export type TouchSnapshot = {
    touchesDown: Touch[];
    touchesPressed: Touch[];
    touchesReleased: Touch[];
};

export const isTouchPointer = (pointerType: string): boolean =>
    pointerType === 'touch' || pointerType === 'pen';

/** Convert client coordinates to logical canvas pixels using the canvas's CSS box. */
export function logicalCanvasPoint(
    clientX: number,
    clientY: number,
    rect: CanvasRect,
    canvasWidth: number,
    canvasHeight: number,
): Point | undefined {
    if (!rect.width || !rect.height) return undefined;
    return {
        x: ((clientX - rect.left) * canvasWidth) / rect.width,
        y: ((clientY - rect.top) * canvasHeight) / rect.height,
    };
}

export type PointerTracker = {
    pointerDown(pointerId: number, pointerType: string, x: number, y: number): boolean;
    pointerMove(pointerId: number, pointerType: string, x: number, y: number): boolean;
    pointerUp(pointerId: number, pointerType: string, x?: number, y?: number): boolean;
    pointerCancel(pointerId: number, pointerType: string): boolean;
    clear(): void;
    flush(): TouchSnapshot;
};

export function createPointerTracker(): PointerTracker {
    const active = new Map<number, Touch>();
    let pressed: Touch[] = [];
    let released: Touch[] = [];

    const release = (touch: Touch) => {
        active.delete(touch.id);
        released.push({ ...touch });
    };

    return {
        pointerDown(pointerId, pointerType, x, y) {
            if (!isTouchPointer(pointerType) || active.has(pointerId)) return false;
            const touch = { id: pointerId, x, y };
            active.set(pointerId, touch);
            pressed.push({ ...touch });
            return true;
        },
        pointerMove(pointerId, pointerType, x, y) {
            if (!isTouchPointer(pointerType)) return false;
            const touch = active.get(pointerId);
            if (!touch) return false;
            touch.x = x;
            touch.y = y;
            return true;
        },
        pointerUp(pointerId, pointerType, x, y) {
            if (!isTouchPointer(pointerType)) return false;
            const touch = active.get(pointerId);
            if (!touch) return false;
            if (x !== undefined && y !== undefined) {
                touch.x = x;
                touch.y = y;
            }
            release(touch);
            return true;
        },
        pointerCancel(pointerId, pointerType) {
            if (!isTouchPointer(pointerType)) return false;
            const touch = active.get(pointerId);
            if (!touch) return false;
            release(touch);
            return true;
        },
        clear() {
            if (active.size === 0) return;
            for (const touch of active.values()) released.push({ ...touch });
            active.clear();
        },
        flush() {
            const touchesDown: Touch[] = [];
            for (const touch of active.values()) touchesDown.push({ ...touch });
            const snapshot = {
                touchesDown,
                touchesPressed: pressed,
                touchesReleased: released,
            };
            pressed = [];
            released = [];
            return snapshot;
        },
    };
}
