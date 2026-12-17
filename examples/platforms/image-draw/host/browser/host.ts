// The playground host for `local:image-draw`. Pixels live in a host-owned buffer behind a
// bigint handle; `present` emits one complete 32x24 RGBA event, never a per-pixel one. A checked
// `OutOfBounds` is a thrown `LaminarThrow` in plain values; the adapter converts for each engine.
// Worker-safe: this module imports only `src/` and local browser-host files, never React or the
// DOM.
import type {
    BrowserPlatformContext,
    BrowserPlatformHost,
    BrowserPlatformRun,
} from '@/src/browser-platform.ts';
import { LaminarThrow } from '@/src/backends/ts/runtime.ts';
import type { ImageDrawPlatformEvent } from './state.ts';

type Canvas = { width: number; height: number; pixels: Uint8Array };

/** The canvases one run allocated, and how many it released. */
type Canvases = {
    live: Map<bigint, Canvas>;
    next: bigint;
    released: number;
};

const canvases = (): Canvases => ({ live: new Map(), next: 1n, released: 0 });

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
function imageDrawOperations(store: Canvases, emit: (event: ImageDrawPlatformEvent) => void) {
    return {
        'Canvas.bounds': (handle: bigint): { width: number; height: number } => {
            const { width, height } = lookup(store, handle);
            return { width, height };
        },
        'Canvas.create': (width: number, height: number): bigint => allocate(store, width, height),
        'Canvas.putPixel'(handle: bigint, x: number, y: number, rgb: Rgb): null {
            if (!drawPixel(lookup(store, handle), x, y, rgb))
                throw new LaminarThrow({ tag: 'OutOfBounds', items: [{ x, y }] });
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

/**
 * The Laminar call that starts the application with the view's canonical `Config` bytes. Without
 * arguments (an editor check or an automatic reload) the empty vector still parses and
 * type-checks; the decoder rejects it at run time, so the pane shows the schema errors.
 */
function entryCall(args: unknown): string {
    const bytes = args instanceof Uint8Array ? args : new Uint8Array();
    return `platformRunInput([:${Array.from(bytes, (byte) => `${byte}`).join(', ')}:])`;
}

/** The host the playground registers for this package's manifest id. */
export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    entryCall,
    createHost({ emit }: BrowserPlatformContext): BrowserPlatformRun {
        // The reducer folds `pixels`, `report` and the exit status; `emit` carries them across the
        // worker boundary.
        const store = canvases();
        const publish = (event: ImageDrawPlatformEvent) => emit(event);
        return {
            finishDocument(value, hasPlatform) {
                publish({ kind: 'exit', status: hasPlatform ? Number(value) : 0 });
            },
            operations: imageDrawOperations(store, publish),
        };
    },
};
