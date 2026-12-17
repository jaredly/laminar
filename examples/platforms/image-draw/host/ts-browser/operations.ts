// The image-draw hosted operations in plain values, shared by the playground (`host/browser/`)
// and the standalone `ts-browser` product. Pixels live in a host-owned buffer behind a bigint
// handle; `present` emits one complete 32x24 RGBA event, never a per-pixel one.
// This module is pure: it imports nothing, so it compiles inside the product's module tree and
// bundles into the worker. A checked `OutOfBounds` is thrown as a `DeclaredThrow`, whose
// `name` and `value` match the adapter's structural check, so the adapter converts it for
// each engine's own `LaminarThrow`.

/** A declared error case thrown to the adapter. `name` and `value` are the structural contract. */
export class DeclaredThrow extends Error {
    readonly value: unknown;
    constructor(value: unknown) {
        super('Laminar throw');
        this.name = 'LaminarThrow';
        this.value = value;
    }
}

/** The events the operations emit: one frame per `present`, one line per `Driver.report`. */
export type CanvasEvent =
    | { kind: 'pixels'; width: number; height: number; rgba: Uint8Array }
    | { kind: 'report'; text: string };

type Canvas = { width: number; height: number; pixels: Uint8Array };

/** The canvases one run allocated, and how many it released. */
export type Canvases = {
    live: Map<bigint, Canvas>;
    next: bigint;
    released: number;
};

/** An empty canvas table for one run. */
export const canvases = (): Canvases => ({ live: new Map(), next: 1n, released: 0 });

const fatal = (message: string): never => {
    throw new Error(message);
};

const lookup = (store: Canvases, handle: bigint): Canvas =>
    store.live.get(handle) ?? fatal('unknown canvas handle');

/** Allocate a canvas in the host's table and return its handle. */
const allocate = (store: Canvases, width: number, height: number): bigint => {
    if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096))
        fatal('canvas dimensions must be positive');
    const handle = store.next++;
    store.live.set(handle, {
        width,
        height,
        pixels: new Uint8Array(width * height * 4),
    });
    return handle;
};

type Rgb = { r: number; g: number; b: number; a: number };

/** Set one pixel; `false` means the coordinate is outside the canvas. */
const drawPixel = (canvas: Canvas, x: number, y: number, { r, g, b, a }: Rgb): boolean => {
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return false;
    const at = (y * canvas.width + x) * 4;
    canvas.pixels[at] = r;
    canvas.pixels[at + 1] = g;
    canvas.pixels[at + 2] = b;
    canvas.pixels[at + 3] = a;
    return true;
};

/**
 * The image-draw operations, keyed by Laminar qualified name, in plain values: `Int` is a number,
 * a canvas is a bare bigint handle from this host's table, and `Rgb` is `{r, g, b, a}`. The
 * table outlives each call, so `create`'s handle reaches `putPixel`, `present` and `release`.
 */
export function imageDrawOperations(store: Canvases, emit: (event: CanvasEvent) => void) {
    return {
        'Canvas.bounds': (handle: bigint): [number, number] => {
            const canvas = lookup(store, handle);
            return [canvas.width, canvas.height];
        },
        'Canvas.create': (width: number, height: number): bigint => allocate(store, width, height),
        'Canvas.putPixel'(handle: bigint, x: number, y: number, rgb: Rgb): null {
            if (!drawPixel(lookup(store, handle), x, y, rgb))
                throw new DeclaredThrow({ tag: 'OutOfBounds', items: [{ x, y }] });
            return null;
        },
        'Canvas.present'(handle: bigint): null {
            const canvas = lookup(store, handle);
            emit({
                kind: 'pixels',
                width: canvas.width,
                height: canvas.height,
                rgba: canvas.pixels.slice(),
            });
            return null;
        },
        'Canvas.release'(handle: bigint): null {
            if (!store.live.delete(handle)) fatal('unknown canvas handle');
            store.released += 1;
            return null;
        },
        'Driver.report'(text: string): null {
            emit({ kind: 'report', text });
            return null;
        },
    };
}
