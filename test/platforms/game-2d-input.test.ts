import { describe, expect, it } from 'bun:test';
import {
    compactKeyLabel,
    createGameInputBuffer,
    keyAccessibleName,
    mouseButtonFor,
} from '@/examples/platforms/game-2d/platform/host/browser/input.ts';

describe('the browser game-2d input buffer', () => {
    it('unions physical and virtual keys without releasing one source for the other', () => {
        const input = createGameInputBuffer();
        input.keyDown('ArrowUp', 'ArrowUp');
        expect(input.flush()).toEqual({
            mouseX: 0,
            mouseY: 0,
            mouseDown: [],
            mousePressed: [],
            mouseReleased: [],
            keysDown: ['ArrowUp'],
            keysPressed: ['ArrowUp'],
            keysReleased: [],
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [],
            wheel: 0,
            quit: false,
        });

        // The virtual press does not add another edge while the keyboard holds the key.
        input.virtualKeyDown(1, 'ArrowUp');
        expect(input.flush()).toMatchObject({
            keysDown: ['ArrowUp'],
            keysPressed: [],
            keysReleased: [],
        });
        // Releasing the virtual source leaves the keyboard's hold untouched.
        input.virtualKeyUp(1);
        expect(input.flush()).toMatchObject({
            keysDown: ['ArrowUp'],
            keysPressed: [],
            keysReleased: [],
        });
        input.keyUp('ArrowUp');
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: [],
            keysReleased: ['ArrowUp'],
        });
    });

    it('keeps a virtual hold when the physical key is released first', () => {
        const input = createGameInputBuffer();
        input.virtualKeyDown(7, 'ArrowDown');
        input.keyDown('ArrowDown', 'ArrowDown');
        expect(input.flush()).toMatchObject({
            keysDown: ['ArrowDown'],
            keysPressed: ['ArrowDown'],
            keysReleased: [],
        });

        input.keyUp('ArrowDown');
        expect(input.flush()).toMatchObject({
            keysDown: ['ArrowDown'],
            keysPressed: [],
            keysReleased: [],
        });
        input.virtualKeyUp(7);
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: [],
            keysReleased: ['ArrowDown'],
        });
    });

    it('tracks two pointers pressing the same virtual key', () => {
        const input = createGameInputBuffer();
        input.virtualKeyDown(1, 'ArrowUp');
        expect(input.flush()).toMatchObject({
            keysDown: ['ArrowUp'],
            keysPressed: ['ArrowUp'],
            keysReleased: [],
        });

        input.virtualKeyDown(2, 'ArrowUp');
        expect(input.flush()).toMatchObject({
            keysDown: ['ArrowUp'],
            keysPressed: [],
            keysReleased: [],
        });

        input.virtualKeyUp(1);
        expect(input.flush()).toMatchObject({
            keysDown: ['ArrowUp'],
            keysPressed: [],
            keysReleased: [],
        });

        input.virtualKeyUp(2);
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: [],
            keysReleased: ['ArrowUp'],
        });
        // A second release for the same pointer is ignored.
        input.virtualKeyUp(2);
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: [],
            keysReleased: [],
        });
    });

    it('preserves both edges of a tap that starts and ends within one frame', () => {
        const input = createGameInputBuffer();
        input.virtualKeyDown(3, 'ArrowUp');
        input.virtualKeyUp(3);
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: ['ArrowUp'],
            keysReleased: ['ArrowUp'],
        });

        input.keyDown('Space', ' ');
        input.keyUp('Space');
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: [' '],
            keysReleased: [' '],
        });
    });

    it('releases a cancelled pointer exactly once', () => {
        const input = createGameInputBuffer();
        input.virtualKeyDown(4, 'ArrowLeft');
        input.flush();
        input.virtualKeyCancel(4);
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: [],
            keysReleased: ['ArrowLeft'],
        });
        input.virtualKeyCancel(4);
        input.virtualKeyUp(4);
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: [],
            keysReleased: [],
        });
    });

    it('clear releases every held physical and virtual key and mouse button', () => {
        const input = createGameInputBuffer();
        input.keyDown('ArrowUp', 'ArrowUp');
        input.virtualKeyDown(1, 'ArrowDown');
        input.mouseDown('left');
        input.flush();

        input.clear();
        expect(input.flush()).toEqual({
            mouseX: 0,
            mouseY: 0,
            mouseDown: [],
            mousePressed: [],
            mouseReleased: ['left'],
            keysDown: [],
            keysPressed: [],
            keysReleased: ['ArrowUp', 'ArrowDown'],
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [],
            wheel: 0,
            quit: false,
        });
        // Old pointer and key releases after clear do not produce stale edges.
        input.virtualKeyUp(1);
        input.keyUp('ArrowUp');
        expect(input.flush()).toMatchObject({
            keysDown: [],
            keysPressed: [],
            keysReleased: [],
            mouseReleased: [],
        });
    });

    it('keeps auto-repeat presses and buffers mouse, wheel and quit state', () => {
        const input = createGameInputBuffer();
        input.keyDown('KeyA', 'a');
        input.flush();
        input.keyDown('KeyA', 'a');
        expect(input.flush()).toMatchObject({ keysDown: ['a'], keysPressed: ['a'] });

        input.mouseMove(12.5, 34.5);
        input.mouseDown('left');
        input.mouseDown('left');
        input.wheel(25);
        input.wheel(-30);
        input.requestQuit();
        expect(input.flush()).toEqual({
            mouseX: 12.5,
            mouseY: 34.5,
            mouseDown: ['left'],
            mousePressed: ['left'],
            mouseReleased: [],
            keysDown: ['a'],
            keysPressed: [],
            keysReleased: [],
            touchesDown: [],
            touchesPressed: [],
            touchesReleased: [],
            wheel: 5,
            quit: true,
        });
        input.mouseUp('left');
        input.mouseUp('left');
        expect(input.flush()).toMatchObject({
            mouseDown: [],
            mousePressed: [],
            mouseReleased: ['left'],
            wheel: 0,
            quit: false,
        });
    });

    it('names compact labels and accessible names', () => {
        expect(compactKeyLabel('ArrowUp')).toBe('▲');
        expect(compactKeyLabel('ArrowDown')).toBe('▼');
        expect(compactKeyLabel(' ')).toBe('Space');
        expect(compactKeyLabel('Enter')).toBe('Enter');
        expect(keyAccessibleName('ArrowUp')).toBe('ArrowUp');
        expect(keyAccessibleName(' ')).toBe('Space');
        expect(mouseButtonFor(0)).toBe('left');
        expect(mouseButtonFor(2)).toBe('right');
        expect(mouseButtonFor(3)).toBeUndefined();
    });
});
