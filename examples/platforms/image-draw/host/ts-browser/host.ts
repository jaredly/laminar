// Hosted operations for the ts-browser adapter (ABI 3). The operations themselves are the pure,
// plain-value module shared with the playground (`operations.ts`); the generated
// `laminar_generated/host-adapter.ts` binds them to the program's runtime values. This file only
// supplies the canvas table and the sinks: `present` copies the finished frame into the ambient
// canvas target that `draw` (index.ts) installed for exactly this call, and `Driver.report`
// collects diagnostics.
import { createHostOperations } from '../../laminar_generated/host-adapter.js';
import { canvases, imageDrawOperations, type CanvasEvent } from './operations.js';

/** The canvas the page draws into. `put` receives one pixel as `[r, g, b, a]`. */
export type CanvasTarget = {
    readonly width: number;
    readonly height: number;
    put(x: number, y: number, rgba: readonly [number, number, number, number]): void;
};

const store = canvases();
let allocatedBefore = 1n;
let releasedBefore = 0;
let target: CanvasTarget | undefined;
let diagnostics: string[] = [];

/** Install (or clear) the ambient canvas target for one synchronous entry. */
export function setTarget(value: CanvasTarget | undefined): void {
    target = value;
}

/** Diagnostic lines the program reported during the last entry. */
export function takeDiagnostics(): string[] {
    const lines = diagnostics;
    diagnostics = [];
    return lines;
}

/** Canvases created and released since the last call; equal after a completed entry. */
export function takeBalance(): { allocated: number; released: number; live: number } {
    const balance = {
        allocated: Number(store.next - allocatedBefore),
        released: store.released - releasedBefore,
        live: store.live.size,
    };
    allocatedBefore = store.next;
    releasedBefore = store.released;
    return balance;
}

/** Drop every canvas a fatal entry left behind (the program never reached `release`). */
export function reclaim(): void {
    store.live.clear();
}

/** Copy one complete frame into the ambient target. */
function present(frame: Extract<CanvasEvent, { kind: 'pixels' }>): void {
    if (!target) throw new Error('no canvas target is installed');
    if (target.width < frame.width || target.height < frame.height)
        throw new Error(
            `canvas target ${target.width}x${target.height} is smaller than the ${frame.width}x${frame.height} frame`,
        );
    for (let y = 0; y < frame.height; y++)
        for (let x = 0; x < frame.width; x++) {
            const at = (y * frame.width + x) * 4;
            target.put(x, y, [
                frame.rgba[at]!,
                frame.rgba[at + 1]!,
                frame.rgba[at + 2]!,
                frame.rgba[at + 3]!,
            ]);
        }
}

/** Every declared operation, bound to the program's runtime; pass to `createProgram`. */
export const hostOperations = createHostOperations(
    imageDrawOperations(store, (event) => {
        if (event.kind === 'pixels') present(event);
        else diagnostics.push(event.text);
    }),
);
