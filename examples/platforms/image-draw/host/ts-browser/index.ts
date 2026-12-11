// The browser module a page imports. `formModel()` describes the configuration controls from
// the generated schema descriptor, `validate` checks a plain object, and `draw` validates,
// encodes the canonical transport bytes and runs the checked program against a canvas target.
// The generated Laminar decoder remains the only constructor of the nominal `Config`; the
// validation here is the same early, agreeing check the native CLI performs.
import { Vector, platformRunInput } from '../../laminar_generated/program.js';
import {
    decodeConfigInput,
    descriptor,
    encodeInput,
    type ConfigInput,
} from '../../laminar_generated/schema/config.js';
import { reclaim, setTarget, takeBalance, takeDiagnostics, type CanvasTarget } from './host.js';

export type { CanvasTarget, ConfigInput };

export type ValidationError = { path: readonly string[]; code: string; expected: string };

export type DrawResult =
    | { ok: true }
    | { ok: false; kind: 'invalid'; errors: readonly ValidationError[] }
    | { ok: false; kind: 'rejected'; status: number; message: string }
    | { ok: false; kind: 'fatal'; message: string };

/** One form control, described from the schema descriptor. Layout is the page's concern. */
export type FormControl =
    | { kind: 'group'; key: string; label: string; controls: readonly FormControl[] }
    | { kind: 'optional'; key: string; label: string; control: FormControl }
    | {
          kind: 'number';
          key: string;
          label: string;
          scalar: string;
          min?: number;
          max?: number;
          step?: number;
          default?: number | string;
      }
    | { kind: 'checkbox'; key: string; label: string; default?: boolean }
    | { kind: 'text'; key: string; label: string; default?: string }
    | {
          kind: 'select';
          key: string;
          label: string;
          options: readonly { value: string; label: string }[];
      };

const INTEGER_RANGES: Record<string, [number, number]> = {
    U8: [0, 255],
    U32: [0, 4294967295],
};

type Shape = {
    kind: string;
    fields?: readonly { key: string; description?: string; shape: Shape; default?: any }[];
    cases?: readonly { name: string; description?: string }[];
    inner?: Shape;
    name?: string;
};

const control = (key: string, label: string, shape: Shape, fallback?: any): FormControl => {
    switch (shape.kind) {
        case 'record':
            return {
                kind: 'group',
                key,
                label,
                controls: shape.fields!.map((f) =>
                    control(f.key, f.description ?? f.key, f.shape, f.default),
                ),
            };
        case 'option':
            return { kind: 'optional', key, label, control: control(key, label, shape.inner!) };
        case 'enum':
            return {
                kind: 'select',
                key,
                label,
                options: shape.cases!.map((c) => ({
                    value: c.name,
                    label: c.description ?? c.name,
                })),
            };
        default: {
            const name = shape.name!;
            if (name === 'Bool')
                return {
                    kind: 'checkbox',
                    key,
                    label,
                    ...(fallback ? { default: fallback.value as boolean } : {}),
                };
            if (name === 'String')
                return {
                    kind: 'text',
                    key,
                    label,
                    ...(fallback ? { default: fallback.value as string } : {}),
                };
            const range = INTEGER_RANGES[name];
            return {
                kind: 'number',
                key,
                label,
                scalar: name,
                ...(range ? { min: range[0], max: range[1] } : {}),
                step: name === 'Float' ? 0 : 1,
                ...(fallback
                    ? { default: fallback.kind === 'int' ? Number(fallback.text) : fallback.value }
                    : {}),
            };
        }
    }
};

/** The configuration form, derived from the generated descriptor and its doc comments. */
export function formModel(): FormControl {
    return control('config', 'Configuration', descriptor as Shape);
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
        const status = platformRunInput(new Vector(Array.from(encoded.bytes as Uint8Array)));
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
