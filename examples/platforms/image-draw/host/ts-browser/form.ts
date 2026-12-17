// The pure form for `local:image-draw`, shared by the standalone `ts-browser` product (`index.ts`
// uses `formModel`) and the playground view (`host/browser/view.tsx` uses the rest): describe the
// application's `Config` form from the compiler's schema descriptor, build the plain object the
// generated encoder expects, and encode it into the canonical bytes a run starts with.
// Main-thread-safe: no React, no DOM and no generated imports. It lives in the `ts-browser` module
// directory because the assembly only compiles and stages files under the declared module.

/** One form control, described from the schema descriptor. Layout is the page's concern. */
export type FormControl =
    | {
          kind: 'group';
          key: string;
          label: string;
          controls: readonly FormControl[];
      }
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

/** A control's value in the form: raw text for numbers and strings, booleans for checkboxes. */
export type FormValue = string | boolean;

/** Form values by dot path (`background.r`, `accent.r`, `width`). */
export type FormValues = Readonly<Record<string, FormValue>>;

export type SchemaError = { code: string; path: readonly string[] };

/** The generated codec's result for a form value. */
export type EncodedInput =
    | { ok: true; bytes: Uint8Array }
    | { ok: false; errors: readonly SchemaError[] };

export type EncodeInput = (value: unknown) => EncodedInput;

/**
 * The key suffix that says an `Option` is `Some`. No Laminar field name contains `$`, so it can
 * never collide with a field, even for an optional nested directly in an optional.
 */
const SOME = '$some';

const INTEGER_RANGES: Record<string, [number, number]> = {
    U8: [0, 255],
    U32: [0, 4294967295],
};

type Shape = {
    kind: string;
    fields?: readonly {
        key: string;
        description?: string;
        shape: Shape;
        default?: any;
    }[];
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
            return {
                kind: 'optional',
                key,
                label,
                control: control(key, label, shape.inner!),
            };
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
                    ? {
                          default: fallback.kind === 'int' ? Number(fallback.text) : fallback.value,
                      }
                    : {}),
            };
        }
    }
};

/** The configuration form, derived from the generated descriptor and its doc comments. */
export function formModel(descriptor: unknown): FormControl {
    return control('config', 'Configuration', descriptor as Shape);
}

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

/** Every control's initial value: its declared default, or an empty value of the right kind. */
function defaultsOf(control: FormControl, path: string, into: Record<string, FormValue>): void {
    switch (control.kind) {
        case 'group':
            for (const child of control.controls) defaultsOf(child, join(path, child.key), into);
            return;
        case 'optional':
            into[join(path, SOME)] = false;
            defaultsOf(control.control, path, into);
            return;
        case 'number':
            into[path] = control.default === undefined ? '' : String(control.default);
            return;
        case 'checkbox':
            into[path] = control.default ?? false;
            return;
        case 'text':
            into[path] = control.default ?? '';
            return;
        case 'select':
            into[path] = control.options[0]?.value ?? '';
            return;
    }
}

/** The initial form values for a model (an optional starts as `None`). */
export function initialValues(model: FormControl): FormValues {
    const values: Record<string, FormValue> = {};
    defaultsOf(model, '', values);
    return values;
}

/**
 * Rebuild the form's values for a new model, keeping the values of fields that still exist and
 * initializing the rest. An automatic reload after the descriptor changed uses this (design
 * decision 7), so the form shows what the previous run used where it still applies.
 */
export function rebaseValues(model: FormControl, previous: FormValues): FormValues {
    const next: Record<string, FormValue> = { ...initialValues(model) };
    for (const key of Object.keys(next))
        if (Object.hasOwn(previous, key)) next[key] = previous[key]!;
    return next;
}

/**
 * The plain object the generated encoder expects: groups become records, an optional becomes
 * `{tag: 'None'}` or `{tag: 'Some', value}`, an enum a case name, and a small integer or float a parsed number, and an `Int`/`U64` its decimal text.
 * Text that does not parse passes through unchanged so the encoder reports `type` for that field.
 */
export function configValue(control: FormControl, values: FormValues): unknown {
    return valueOf(control, '', values);
}

function valueOf(control: FormControl, path: string, values: FormValues): unknown {
    switch (control.kind) {
        case 'group':
            return Object.fromEntries(
                control.controls.map((child) => [
                    child.key,
                    valueOf(child, join(path, child.key), values),
                ]),
            );
        case 'optional':
            return values[join(path, SOME)] === true
                ? { tag: 'Some', value: valueOf(control.control, path, values) }
                : { tag: 'None' };
        case 'number': {
            const raw = values[path];
            if (typeof raw !== 'string') return raw;
            // `Int` and `U64` cross the codec as canonical decimal text, not as JS numbers.
            if (control.scalar === 'Int' || control.scalar === 'U64') return raw.trim();
            const parsed = Number(raw);
            return raw.trim() !== '' && Number.isFinite(parsed) ? parsed : raw;
        }
        case 'checkbox':
            return values[path] === true;
        case 'text':
        case 'select':
            return typeof values[path] === 'string' ? values[path] : '';
    }
}

export type SubmitResult = {
    /** Whether the configuration encoded and `start` was called. */
    started: boolean;
    /** The encoder's errors by field path; each entry is `code:path`. */
    errors: Readonly<Record<string, readonly string[]>>;
};

/**
 * The one submit path the view and its test share: build the value, validate it through the
 * generated codec, and only start the run when encoding succeeds. A rejected value never starts.
 */
export function encodeForm(
    model: FormControl,
    values: FormValues,
    encodeInput: EncodeInput,
    start: (bytes: Uint8Array) => void,
): SubmitResult {
    const encoded = encodeInput(configValue(model, values));
    if (!encoded.ok) {
        const errors: Record<string, string[]> = {};
        for (const error of encoded.errors) {
            const key = error.path.join('.');
            (errors[key] ??= []).push(`${error.code}:${key}`);
        }
        return { started: false, errors };
    }
    start(encoded.bytes);
    return { started: true, errors: {} };
}
