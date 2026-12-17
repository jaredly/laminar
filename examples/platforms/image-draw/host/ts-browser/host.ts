// Hosted operations for the ts-browser adapter. Pixels live in a host-owned buffer behind a
// bigint handle; `present` copies the finished frame into the ambient canvas target that
// `draw` (index.ts) installed for exactly this call. A checked `BoundsError` is thrown as the
// generated runtime's `LaminarThrow`, so no foreign error code is involved.
import { LaminarThrow } from '../../laminar_generated/program.js';

/** The canvas the page draws into. `put` receives one pixel as `[r, g, b, a]`. */
export type CanvasTarget = {
    readonly width: number;
    readonly height: number;
    put(x: number, y: number, rgba: readonly [number, number, number, number]): void;
};

type Canvas = { width: number; height: number; pixels: Uint8Array };

const live = new Map<bigint, Canvas>();
let next = 1n;
let allocated = 0;
let released = 0;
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
    const balance = { allocated, released, live: live.size };
    allocated = 0;
    released = 0;
    return balance;
}

/** Drop every canvas a fatal entry left behind (the program never reached `release`). */
export function reclaim(): void {
    live.clear();
}

const fatal = (message: string): never => {
    throw new Error(message);
};

const lookup = (handle: bigint): Canvas => live.get(handle) ?? fatal('unknown canvas handle');

/** `Canvas.bounds :: (~Canvas) => {width: Int, height: Int}` */
export function bounds(handle: bigint): { width: number; height: number } {
    const { width, height } = lookup(handle);
    return { width, height };
}

/** `Canvas.create :: (Int, Int) => mut Canvas` */
export function create(width: number | bigint, height: number | bigint): bigint {
    const w = Number(width);
    const h = Number(height);
    if (!(w > 0 && h > 0 && w <= 4096 && h <= 4096)) fatal('canvas dimensions must be positive');
    const handle = next++;
    live.set(handle, { width: w, height: h, pixels: new Uint8Array(w * h * 4) });
    allocated += 1;
    return handle;
}

/** `Canvas.putPixel :: (~Canvas, Int, Int, Rgb) ={BoundsError, !Draw}> ()` */
export function putPixel(
    handle: bigint,
    x: number | bigint,
    y: number | bigint,
    rgb: { readonly items: readonly [{ r: number; g: number; b: number; a: number }] },
): null {
    const canvas = lookup(handle);
    const px = Number(x);
    const py = Number(y);
    if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height)
        throw new LaminarThrow({ tag: 'OutOfBounds', items: [{ x: px, y: py }] });
    const at = (py * canvas.width + px) * 4;
    const { r, g, b, a } = rgb.items[0];
    canvas.pixels[at] = r;
    canvas.pixels[at + 1] = g;
    canvas.pixels[at + 2] = b;
    canvas.pixels[at + 3] = a;
    return null;
}

/** `Canvas.present :: (~Canvas) ={!Draw}> ()` copies the frame to the page's canvas. */
export function present(handle: bigint): null {
    const canvas = lookup(handle);
    if (!target) return fatal('no canvas target is installed');
    if (target.width < canvas.width || target.height < canvas.height)
        fatal(
            `canvas target ${target.width}x${target.height} is smaller than the ${canvas.width}x${canvas.height} frame`,
        );
    for (let y = 0; y < canvas.height; y++)
        for (let x = 0; x < canvas.width; x++) {
            const at = (y * canvas.width + x) * 4;
            target.put(x, y, [
                canvas.pixels[at]!,
                canvas.pixels[at + 1]!,
                canvas.pixels[at + 2]!,
                canvas.pixels[at + 3]!,
            ]);
        }
    return null;
}

/** `Canvas.release :: (mut Canvas) => ()` */
export function release(handle: bigint): null {
    if (!live.delete(handle)) fatal('unknown canvas handle');
    released += 1;
    return null;
}

/** `Driver.report :: (String) => ()` collects diagnostics for the page to show. */
export function report(text: string): null {
    diagnostics.push(text);
    return null;
}
