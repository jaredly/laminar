// The browser module a page imports. `formModel()` describes the configuration controls from
// the generated schema descriptor, `validate` checks a plain object, and `draw` validates,
// encodes the canonical transport bytes and runs the checked program against a canvas target.
// The generated Laminar decoder remains the only constructor of the nominal `Config`; the
// validation here is the same early, agreeing check the native CLI performs.
import { createProgram } from '../../laminar_generated/program.js';
import {
    decodeConfigInput,
    descriptor,
    encodeInput,
    type ConfigInput,
} from '../../laminar_generated/schema/config.js';
import {
    hostOperations,
    reclaim,
    setTarget,
    takeBalance,
    takeDiagnostics,
    type CanvasTarget,
} from './host.js';
import { formModel as buildFormModel, type FormControl } from './form.js';

export type { CanvasTarget, ConfigInput, FormControl };

export type ValidationError = { path: readonly string[]; code: string; expected: string };

export type DrawResult =
    | { ok: true }
    | { ok: false; kind: 'invalid'; errors: readonly ValidationError[] }
    | { ok: false; kind: 'rejected'; status: number; message: string }
    | { ok: false; kind: 'fatal'; message: string };

/** The configuration form, derived from the generated descriptor and its doc comments. */
export function formModel(): FormControl {
    return buildFormModel(descriptor);
}

/** Validate a plain object against the generated schema; errors carry code and path. */
export function validate(
    input: unknown,
): { ok: true; value: unknown } | { ok: false; errors: readonly ValidationError[] } {
    const result = decodeConfigInput(input);
    return result.ok ? { ok: true, value: result.value } : { ok: false, errors: result.errors };
}

/**
 * Draw one configuration into `target`. The module is reusable: a successful call, a rejected
 * configuration and a declared failure all leave it ready for the next call, and a fatal
 * outcome reclaims every canvas the failed entry left behind.
 */
export function draw(target: CanvasTarget, config: unknown): DrawResult {
    const encoded = encodeInput(config);
    if (!encoded.ok) return { ok: false, kind: 'invalid', errors: encoded.errors };
    setTarget(target);
    takeDiagnostics();
    takeBalance();
    try {
        // One program instance per entry keeps each run's arena independent.
        const program = createProgram(hostOperations);
        const status = program.platformRunInput(
            program.values.copyFromUint8Array(encoded.bytes as Uint8Array),
        );
        const balance = takeBalance();
        if (status === 0 && balance.allocated !== balance.released)
            return { ok: false, kind: 'fatal', message: 'a canvas was not released' };
        return status === 0
            ? { ok: true }
            : { ok: false, kind: 'rejected', status, message: takeDiagnostics().join('\n') };
    } catch (error) {
        reclaim();
        return {
            ok: false,
            kind: 'fatal',
            message: error instanceof Error ? error.message : String(error),
        };
    } finally {
        setTarget(undefined);
    }
}

/** Wrap an `HTMLCanvasElement` as a canvas target. DOM mounting is not part of the test gate. */
export function canvasTargetFor(element: HTMLCanvasElement): CanvasTarget {
    const context = element.getContext('2d');
    if (!context) throw new Error('2d canvas context is unavailable');
    return {
        width: element.width,
        height: element.height,
        put(x, y, [r, g, b, a]) {
            context.fillStyle = `rgba(${r}, ${g}, ${b}, ${a / 255})`;
            context.clearRect(x, y, 1, 1);
            context.fillRect(x, y, 1, 1);
        },
    };
}
