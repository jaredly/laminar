// Shared touch scenarios for examples/platforms/game-2d/apps/asteroids.lm. The headless C host
// steps at 1/60s, while worker tests fix the browser host clock at 0.05s; the action schedule is
// scaled per dt so both lanes exercise the same gestures and effects.

export type TouchAction =
    | { kind: 'down'; id: number; x: number; y: number }
    | { kind: 'move'; id: number; x: number; y: number }
    | { kind: 'up'; id: number }
    | { kind: 'cancel'; id: number }
    | { kind: 'keydown'; key: string }
    | { kind: 'keyup'; key: string };

export type FrameActions = TouchAction[];

export type FrameRange = { start: number; end: number };

export type AsteroidsTouchScenario = {
    frames: FrameActions[];
    marks: {
        gameOver: FrameRange;
        restartTap: number;
        steerBaseline: FrameRange;
        steerUp: FrameRange;
        steerUpRelease: FrameRange;
        steerDown: FrameRange;
        steerDownRelease: FrameRange;
        holdAll: FrameRange;
        cancelAll: number;
        afterCancel: FrameRange;
        slideBefore: FrameRange;
        slideOutside: FrameRange;
        slideRelease: number;
        fireTap: number;
        afterFireTap: FrameRange;
    };
};

export function asteroidsTouchScenario(dt: number): AsteroidsTouchScenario {
    const frames: FrameActions[] = [];
    const push = (actions: FrameActions = []): number => {
        frames.push(actions);
        return frames.length;
    };
    const framesFor = (seconds: number): number => Math.max(4, Math.ceil(seconds / dt - 1e-9));
    const pushRange = (count: number, first: FrameActions = []): FrameRange => {
        const start = frames.length + 1;
        for (let i = 0; i < count; i++) push(i === 0 ? first : []);
        return { start, end: frames.length };
    };

    // Die three times by holding the thruster, steering left at the start of each life. The ranges and
    // the restart tap were measured against the deterministic seed: the game is over well before
    // the tap.
    const fast = dt > 1 / 45;
    const tapFrame = fast ? 900 : 2300;
    const steerRanges: [number, number][] = fast
        ? [
              [1, 9],
              [41, 49],
              [81, 90],
          ]
        : [
              [1, 26],
              [125, 145],
              [265, 290],
          ];
    for (let frame = 1; frame <= tapFrame - 1; frame++) {
        const actions: FrameActions = [];
        if (frame === 1) actions.push({ kind: 'down', id: 1, x: 900, y: 150 });
        const steer = steerRanges.find(([start, end]) => frame >= start && frame <= end);
        if (steer) {
            if (frame === steer[0]) actions.push({ kind: 'down', id: 2, x: 200, y: 300 });
            actions.push({ kind: 'move', id: 2, x: 200, y: 204 });
        } else if (steerRanges.some(([, end]) => frame === end + 1)) {
            actions.push({ kind: 'up', id: 2 });
        }
        push(actions);
    }
    // A new touch while game over restarts classic play; release the held thrust finger with it.
    push([
        { kind: 'up', id: 1 },
        { kind: 'down', id: 9, x: 100, y: 100 },
        { kind: 'up', id: 9 },
    ]);
    const gameOver: FrameRange = { start: tapFrame - 5, end: tapFrame - 1 };

    const D = framesFor(0.2);
    const H = framesFor(0.3);
    const C = framesFor(0.3);

    const steerBaseline = pushRange(D);
    const steerUp = pushRange(D, [
        { kind: 'down', id: 2, x: 200, y: 300 },
        { kind: 'move', id: 2, x: 200, y: 204 },
    ]);
    const steerUpRelease = pushRange(D, [{ kind: 'up', id: 2 }]);
    const steerDown = pushRange(D, [
        { kind: 'down', id: 2, x: 200, y: 204 },
        { kind: 'move', id: 2, x: 200, y: 300 },
    ]);
    const steerDownRelease = pushRange(D, [{ kind: 'up', id: 2 }]);

    const reset = () => {
        push([{ kind: 'keydown', key: '1' }]);
        push([{ kind: 'keyup', key: '1' }]);
    };

    reset();
    const holdAll = pushRange(H, [
        { kind: 'down', id: 1, x: 900, y: 150 },
        { kind: 'down', id: 2, x: 200, y: 300 },
        { kind: 'move', id: 2, x: 200, y: 396 },
        { kind: 'down', id: 3, x: 900, y: 550 },
    ]);
    const cancelAll = push([
        { kind: 'cancel', id: 1 },
        { kind: 'cancel', id: 2 },
        { kind: 'cancel', id: 3 },
    ]);
    const afterCancel = pushRange(C);

    reset();
    const slideBefore = pushRange(D, [
        { kind: 'down', id: 1, x: 900, y: 150 },
        { kind: 'down', id: 2, x: 200, y: 300 },
        { kind: 'move', id: 2, x: 200, y: 204 },
    ]);
    const slideOutside = pushRange(D, [
        { kind: 'move', id: 1, x: 900, y: 550 },
        { kind: 'move', id: 2, x: 900, y: 550 },
    ]);
    const slideRelease = push([
        { kind: 'up', id: 1 },
        { kind: 'up', id: 2 },
    ]);

    reset();
    const fireTap = push([
        { kind: 'down', id: 3, x: 900, y: 550 },
        { kind: 'up', id: 3 },
    ]);
    const afterFireTap = pushRange(C);

    return {
        frames,
        marks: {
            gameOver,
            restartTap: tapFrame,
            steerBaseline,
            steerUp,
            steerUpRelease,
            steerDown,
            steerDownRelease,
            holdAll,
            cancelAll,
            afterCancel,
            slideBefore,
            slideOutside,
            slideRelease,
            fireTap,
            afterFireTap,
        },
    };
}

/** Render the scenario as one C host headless script line per frame. */
export function scenarioScript(frames: FrameActions[]): string {
    const token = (action: TouchAction): string => {
        switch (action.kind) {
            case 'down':
                return `touchdown:${action.id},${action.x},${action.y}`;
            case 'move':
                return `touchmove:${action.id},${action.x},${action.y}`;
            case 'up':
                return `touchup:${action.id}`;
            case 'cancel':
                return `touchcancel:${action.id}`;
            case 'keydown':
                return `keydown:${action.key}`;
            case 'keyup':
                return `keyup:${action.key}`;
        }
    };
    return frames.map((actions) => actions.map(token).join(' ')).join('\n') + '\n';
}
