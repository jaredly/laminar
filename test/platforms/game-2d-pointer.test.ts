import { describe, expect, it } from 'bun:test';
import { createGameInputBuffer } from '@/examples/platforms/game-2d/platform/host/browser/input.ts';
import {
    createPointerTracker,
    logicalCanvasPoint,
} from '@/examples/platforms/game-2d/platform/host/browser/pointer.ts';

describe('the browser game-2d pointer tracker', () => {
    it('tracks multiple touch and pen pointers with stable ids', () => {
        const tracker = createPointerTracker();
        expect(tracker.pointerDown(1, 'touch', 10, 20)).toBe(true);
        expect(tracker.pointerDown(2, 'pen', 30, 40)).toBe(true);
        expect(tracker.pointerDown(3, 'touch', 50, 60)).toBe(true);
        // A duplicate down for an active contact does not add another press edge.
        expect(tracker.pointerDown(2, 'pen', 99, 99)).toBe(false);
        expect(tracker.flush()).toEqual({
            touchesDown: [
                { id: 1, x: 10, y: 20 },
                { id: 2, x: 30, y: 40 },
                { id: 3, x: 50, y: 60 },
            ],
            touchesPressed: [
                { id: 1, x: 10, y: 20 },
                { id: 2, x: 30, y: 40 },
                { id: 3, x: 50, y: 60 },
            ],
            touchesReleased: [],
        });

        expect(tracker.pointerMove(2, 'pen', 35.5, 45.25)).toBe(true);
        expect(tracker.flush()).toEqual({
            touchesDown: [
                { id: 1, x: 10, y: 20 },
                { id: 2, x: 35.5, y: 45.25 },
                { id: 3, x: 50, y: 60 },
            ],
            touchesPressed: [],
            touchesReleased: [],
        });
    });

    it('keeps updating a captured pointer outside the canvas', () => {
        const tracker = createPointerTracker();
        tracker.pointerDown(4, 'touch', 20, 30);
        tracker.flush();
        expect(tracker.pointerMove(4, 'touch', -25, 650)).toBe(true);
        expect(tracker.flush().touchesDown).toEqual([{ id: 4, x: -25, y: 650 }]);
        expect(tracker.pointerUp(4, 'touch', -30, 660)).toBe(true);
        expect(tracker.flush()).toEqual({
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [{ id: 4, x: -30, y: 660 }],
        });
    });

    it('keeps both edges of a press and release between frames', () => {
        const tracker = createPointerTracker();
        tracker.pointerDown(5, 'touch', 12, 34);
        tracker.pointerMove(5, 'touch', 15, 37);
        tracker.pointerUp(5, 'touch', 16, 38);
        expect(tracker.flush()).toEqual({
            touchesDown: [],
            touchesPressed: [{ id: 5, x: 12, y: 34 }],
            touchesReleased: [{ id: 5, x: 16, y: 38 }],
        });
        expect(tracker.flush()).toEqual({
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [],
        });
    });

    it('cancels only the cancelled contact and reports it once', () => {
        const tracker = createPointerTracker();
        tracker.pointerDown(1, 'touch', 10, 20);
        tracker.pointerDown(2, 'touch', 30, 40);
        tracker.flush();
        tracker.pointerMove(1, 'touch', 11, 21);
        expect(tracker.pointerCancel(1, 'touch')).toBe(true);
        expect(tracker.pointerCancel(1, 'touch')).toBe(false);
        expect(tracker.pointerUp(1, 'touch')).toBe(false);
        expect(tracker.flush()).toEqual({
            touchesDown: [{ id: 2, x: 30, y: 40 }],
            touchesPressed: [],
            touchesReleased: [{ id: 1, x: 11, y: 21 }],
        });
    });

    it('clears every active contact on blur or reset without stale releases', () => {
        const tracker = createPointerTracker();
        tracker.pointerDown(1, 'touch', 10, 20);
        tracker.pointerDown(2, 'pen', 30, 40);
        tracker.flush();
        tracker.pointerMove(1, 'touch', 15, 25);
        tracker.clear();
        expect(tracker.flush()).toEqual({
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [
                { id: 1, x: 15, y: 25 },
                { id: 2, x: 30, y: 40 },
            ],
        });
        tracker.pointerUp(1, 'touch', 99, 99);
        tracker.pointerCancel(2, 'pen');
        tracker.clear();
        expect(tracker.flush()).toEqual({
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [],
        });
    });

    it('keeps a pending press when clear releases an active contact', () => {
        const tracker = createPointerTracker();
        tracker.pointerDown(7, 'touch', 4, 5);
        tracker.clear();
        expect(tracker.flush()).toEqual({
            touchesDown: [],
            touchesPressed: [{ id: 7, x: 4, y: 5 }],
            touchesReleased: [{ id: 7, x: 4, y: 5 }],
        });
    });

    it('ignores mouse pointers on the touch path', () => {
        const tracker = createPointerTracker();
        expect(tracker.pointerDown(1, 'mouse', 10, 20)).toBe(false);
        expect(tracker.pointerMove(1, 'mouse', 15, 25)).toBe(false);
        expect(tracker.pointerUp(1, 'mouse', 15, 25)).toBe(false);
        expect(tracker.pointerCancel(1, 'mouse')).toBe(false);
        expect(tracker.flush()).toEqual({
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [],
        });

        tracker.pointerDown(1, 'touch', 10, 20);
        tracker.flush();
        tracker.pointerMove(1, 'mouse', 100, 200);
        tracker.pointerUp(1, 'mouse', 100, 200);
        expect(tracker.flush().touchesDown).toEqual([{ id: 1, x: 10, y: 20 }]);
    });

    it('converts client coordinates to logical canvas pixels for a scaled canvas', () => {
        const rect = { left: 10, top: 20, width: 400, height: 300 };
        expect(logicalCanvasPoint(10, 20, rect, 800, 600)).toEqual({ x: 0, y: 0 });
        expect(logicalCanvasPoint(410, 320, rect, 800, 600)).toEqual({ x: 800, y: 600 });
        expect(logicalCanvasPoint(210, 170, rect, 800, 600)).toEqual({ x: 400, y: 300 });
        expect(logicalCanvasPoint(-10, 5, rect, 800, 600)).toEqual({ x: -40, y: -30 });
        expect(logicalCanvasPoint(10, 20, { ...rect, width: 0 }, 800, 600)).toBeUndefined();
        expect(logicalCanvasPoint(10, 20, { ...rect, height: 0 }, 800, 600)).toBeUndefined();

        // Mouse and touch use the same point, so CSS scaling cannot make them disagree.
        const point = logicalCanvasPoint(110, 95, rect, 800, 600)!;
        const input = createGameInputBuffer();
        input.mouseMove(point.x, point.y);
        input.pointerDown(9, 'touch', point.x, point.y);
        expect(input.flush()).toEqual({
            mouseX: 200,
            mouseY: 150,
            mouseDown: [],
            mousePressed: [],
            mouseReleased: [],
            keysDown: [],
            keysPressed: [],
            keysReleased: [],
            touchesDown: [{ id: 9, x: 200, y: 150 }],
            touchesPressed: [{ id: 9, x: 200, y: 150 }],
            touchesReleased: [],
            wheel: 0,
            quit: false,
        });
    });
});

describe('the browser game-2d input buffer touch integration', () => {
    it('flushes touch movement, release and cancel through the input record', () => {
        const input = createGameInputBuffer();
        input.pointerDown(1, 'touch', 10, 20);
        input.pointerDown(2, 'pen', 30, 40);
        expect(input.flush()).toMatchObject({
            touchesDown: [
                { id: 1, x: 10, y: 20 },
                { id: 2, x: 30, y: 40 },
            ],
            touchesPressed: [
                { id: 1, x: 10, y: 20 },
                { id: 2, x: 30, y: 40 },
            ],
            touchesReleased: [],
        });

        input.pointerMove(1, 'touch', 15, 25);
        input.pointerUp(2, 'pen', 35, 45);
        expect(input.flush()).toMatchObject({
            touchesDown: [{ id: 1, x: 15, y: 25 }],
            touchesPressed: [],
            touchesReleased: [{ id: 2, x: 35, y: 45 }],
        });

        input.pointerCancel(1, 'touch');
        expect(input.flush()).toMatchObject({
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [{ id: 1, x: 15, y: 25 }],
        });
    });

    it('clearTouches releases active contacts but leaves keys and mouse buttons held', () => {
        const input = createGameInputBuffer();
        input.keyDown('ArrowUp', 'ArrowUp');
        input.mouseDown('left');
        input.pointerDown(1, 'touch', 10, 20);
        input.flush();

        input.clearTouches();
        expect(input.flush()).toMatchObject({
            mouseDown: ['left'],
            keysDown: ['ArrowUp'],
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [{ id: 1, x: 10, y: 20 }],
        });

        input.pointerDown(2, 'touch', 30, 40);
        input.flush();
        input.clear();
        expect(input.flush()).toMatchObject({
            mouseDown: [],
            mouseReleased: ['left'],
            keysDown: [],
            keysReleased: ['ArrowUp'],
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [{ id: 2, x: 30, y: 40 }],
        });
    });
});
