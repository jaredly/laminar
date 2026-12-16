// The playground host for `local:image-draw`. Pixels live in a host-owned buffer behind a
// bigint handle; `present` emits one complete 32x24 RGBA event, never a per-pixel one. A checked
// `OutOfBounds` is a `foreignError` on the reference evaluator and a `LaminarThrow` on the
// compiled TypeScript runtime, matching each engine's host protocol. Worker-safe: this module
// imports only `src/` and local browser-host files, never React or the DOM.
import {
    foreignError,
    type Argument,
    type Data,
    type ForeignOperation,
} from '../../../../../src/eval-typed.ts';
import {
    hostedDefinitions,
    type BrowserPlatformContext,
    type BrowserPlatformHost,
    type BrowserPlatformRun,
} from '../../../../../src/browser-platform.ts';
import type { WordValue } from '../../../../../src/typed-ir/typed-ir.ts';
import { LaminarThrow } from '../../../../../src/backends/ts/runtime.ts';
import { fieldNames } from '../../../../../src/runtime-values.ts';
import type { ImageDrawPlatformEvent } from './state.ts';

/** The manifest id from `platform.json`; the playground's registries select hosts by it. */
export const imageDrawPlatformId = 'local:image-draw';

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
    store.live.set(handle, { width, height, pixels: new Uint8Array(width * height * 4) });
    return handle;
};

/**
 * A reference borrow arrives as a lens; its focus is the value the host returned. The compiled
 * runtime passes the value itself.
 */
const focus = (argument: Argument): Data =>
    argument && typeof argument === 'object' && (argument as { kind?: string }).kind === 'lens'
        ? (argument as { peek(): Data }).peek()
        : (argument as Data);

const isWord = (value: unknown): value is WordValue =>
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as { kind?: string }).kind === 'word';

/** An integer crosses as `Int` (bigint on the reference evaluator), a `WordValue`, or a number. */
const integerOf = (argument: Argument): number => {
    const value = focus(argument);
    if (typeof value === 'number') return value;
    if (typeof value === 'bigint') return Number(value);
    if (isWord(value)) return Number(value.value);
    return fatal('image-draw: expected an integer argument');
};

/** The handle is a `WordValue` (the host's returned resource) or a bigint (the compiled engine). */
const handleOf = (argument: Argument): bigint => {
    const value = focus(argument);
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number') return BigInt(value);
    if (isWord(value)) return value.value;
    return fatal('image-draw: expected a canvas handle');
};

const numberValue = (value: unknown): number =>
    typeof value === 'number'
        ? value
        : typeof value === 'bigint'
          ? Number(value)
          : isWord(value)
            ? Number(value.value)
            : fatal('image-draw: expected an integer value');

type Rgb = { r: number; g: number; b: number; a: number };

/**
 * `Rgb` arrives as the nominal wrapper (`{kind|tag, items: [record]}`). The reference evaluator's
 * record is the array of its fields in sorted name order (a, b, g, r), with the names carried
 * beside the array; the compiled runtime's record is a plain `{r, g, b, a}` object.
 */
const rgbOf = (value: unknown): Rgb => {
    const record = (value as { items?: readonly unknown[] } | null)?.items?.[0];
    if (Array.isArray(record)) {
        const names =
            fieldNames.get(record) ??
            fatal('image-draw: the reference Rgb record lost its field names');
        const field = (name: string) => {
            const at = names.indexOf(name);
            if (at < 0) fatal(`image-draw: the Rgb record has no ${name} field`);
            return record[at];
        };
        return {
            r: numberValue(field('r')),
            g: numberValue(field('g')),
            b: numberValue(field('b')),
            a: numberValue(field('a')),
        };
    }
    if (record && typeof record === 'object') {
        const { r, g, b, a } = record as Record<string, unknown>;
        return {
            r: numberValue(r),
            g: numberValue(g),
            b: numberValue(b),
            a: numberValue(a),
        };
    }
    return fatal('image-draw: expected an Rgb value');
};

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
 * Reference-evaluator hooks. The canvas table outlives the call, so `create`'s returned handle
 * reaches `putPixel`, `present` and `release` unchanged.
 */
export function imageDrawForeign(
    operations: readonly { id: string }[],
    store: Canvases,
    emit: (event: ImageDrawPlatformEvent) => void,
): ReadonlyMap<string, ForeignOperation> {
    const hooks: Record<string, ForeignOperation> = {
        'Canvas.create': function* (args) {
            return {
                kind: 'word',
                type: 'U32',
                value: allocate(store, integerOf(args[0]!), integerOf(args[1]!)),
            } satisfies WordValue;
        },
        'Canvas.putPixel': function* (args) {
            const canvas = lookup(store, handleOf(args[0]!));
            const x = integerOf(args[1]!);
            const y = integerOf(args[2]!);
            const rgb = rgbOf(focus(args[3]!));
            if (!drawPixel(canvas, x, y, rgb))
                return foreignError('OutOfBounds', { x: BigInt(x), y: BigInt(y) });
            return null;
        },
        'Canvas.present': function* (args) {
            const canvas = lookup(store, handleOf(args[0]!));
            emit({
                kind: 'pixels',
                width: canvas.width,
                height: canvas.height,
                rgba: canvas.pixels.slice(),
            });
            return null;
        },
        'Canvas.release': function* (args) {
            const handle = handleOf(args[0]!);
            if (!store.live.delete(handle)) fatal('unknown canvas handle');
            store.released += 1;
            return null;
        },
        'Driver.report': function* (args) {
            emit({ kind: 'report', text: String(args[0]) });
            return null;
        },
    };
    const definitions = hostedDefinitions(operations);
    return new Map(Object.entries(hooks).map(([name, hook]) => [definitions.get(name)!, hook]));
}

/**
 * The compiled TypeScript host operations, under the `ts-browser` adapter's symbols. The browser
 * runs no boundary adapter, so resource handles are bare bigints and records are plain objects.
 */
export function imageDrawHostOperations(
    store: Canvases,
    emit: (event: ImageDrawPlatformEvent) => void,
): Record<string, (...args: any[]) => unknown> {
    return {
        create(width: number | bigint, height: number | bigint): bigint {
            return allocate(store, numberValue(width), numberValue(height));
        },
        putPixel(handle: bigint, x: number | bigint, y: number | bigint, rgb: unknown): null {
            const canvas = lookup(store, handleOf(handle));
            const px = numberValue(x);
            const py = numberValue(y);
            if (!drawPixel(canvas, px, py, rgbOf(rgb)))
                throw new LaminarThrow({ tag: 'OutOfBounds', items: [{ x: px, y: py }] });
            return null;
        },
        present(handle: bigint): null {
            const canvas = lookup(store, handleOf(handle));
            emit({
                kind: 'pixels',
                width: canvas.width,
                height: canvas.height,
                rgba: canvas.pixels.slice(),
            });
            return null;
        },
        release(handle: bigint): null {
            if (!store.live.delete(handleOf(handle))) fatal('unknown canvas handle');
            store.released += 1;
            return null;
        },
        report(text: string): null {
            emit({ kind: 'report', text: String(text) });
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
    createHost({ emit, operations }: BrowserPlatformContext): BrowserPlatformRun {
        // The reducer folds `pixels`, `report` and the exit status; `emit` carries them across the
        // worker boundary.
        const store = canvases();
        const publish = (event: ImageDrawPlatformEvent) => emit(event);
        return {
            finishDocument(value, hasPlatform) {
                publish({ kind: 'exit', status: hasPlatform ? Number(value) : 0 });
            },
            foreign: imageDrawForeign(operations, store, publish),
            hostOperations: imageDrawHostOperations(store, publish),
        };
    },
};
