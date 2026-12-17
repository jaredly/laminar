// The pane for `local:image-draw`: a `Config` form built from the compiler's schema descriptor,
// a Run button that encodes it into the canonical bytes and starts the run, the fixed 32x24
// canvas, the program's report lines and its exit status.
//
// It may import the playground's shared console UI; the view contract itself is a type-only
// import, so the registries never load React. The descriptor and its encoder are compiler output,
// never user input, and the encoder is evaluated once per descriptor with `new Function` (design
// decision 6), as the built `ts-browser` product's codec is.
import React from 'react';
import { ConsoleStatus } from '@/web/console-view.tsx';
import type {
    BrowserPlatformView,
    BrowserPlatformViewProps,
} from '@/web/browser-platform-views.tsx';
import type { PlatformSchema } from '@/src/browser-platform.ts';
import {
    encodeForm,
    formModel,
    initialValues,
    rebaseValues,
    type EncodeInput,
    type FormControl,
    type FormValue,
    type FormValues,
} from './form.ts';
import {
    imageDrawPlatformReducer,
    type ImageDrawPlatformEvent,
    type ImageDrawPlatformState,
} from './state.ts';

const SOME = '$some';

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

/** The generated codec, evaluated from the compiler's `runtime` output. */
function encoderFor(runtime: string): EncodeInput {
    const evaluate = new Function(`${runtime}\nreturn { encodeInput };`) as () => {
        encodeInput: EncodeInput;
    };
    return evaluate().encodeInput;
}

/** The application's `Config` schema, if the active document requires one. */
const configSchema = (schemas?: readonly PlatformSchema[]) =>
    schemas?.find((schema) => schema.name === 'Config');

function FieldError({ errors }: { errors?: readonly string[] }) {
    if (!errors?.length) return null;
    return (
        <span className="image-draw-error" role="alert" style={{color:'red'}}>
            Errors: {errors.join(', ')}
        </span>
    );
}

type ControlProps = {
    control: FormControl;
    /** The control's own dot path; the root group uses the empty path. */
    path: string;
    values: FormValues;
    errors: Readonly<Record<string, readonly string[]>>;
    onChange(path: string, value: FormValue): void;
    disabled: boolean;
};

/** Render one control, recursively. Layout is this pane's concern; the model is pure. */
function FormControlView({ control, path, values, errors, onChange, disabled }: ControlProps) {
    switch (control.kind) {
        case 'group':
            return (
                <fieldset className="image-draw-group">
                    <legend>{control.label}</legend>
                    {control.controls.map((child) => (
                        <FormControlView
                            key={child.key}
                            control={child}
                            path={join(path, child.key)}
                            values={values}
                            errors={errors}
                            onChange={onChange}
                            disabled={disabled}
                        />
                    ))}
                </fieldset>
            );
        case 'optional': {
            const enabled = values[join(path, SOME)] === true;
            return (
                <div className="image-draw-control">
                    <label>
                        <input
                            type="checkbox"
                            checked={enabled}
                            disabled={disabled}
                            onChange={(event) =>
                                onChange(join(path, SOME), event.currentTarget.checked)
                            }
                        />
                        {` ${control.label}`}
                    </label>
                    {enabled && (
                        <FormControlView
                            control={control.control}
                            path={path}
                            values={values}
                            errors={errors}
                            onChange={onChange}
                            disabled={disabled}
                        />
                    )}
                    <FieldError errors={errors[path]} />
                </div>
            );
        }
        case 'number':
            return (
                <label className="image-draw-control">
                    <span>{control.label}</span>
                    <input
                        type="number"
                        value={typeof values[path] === 'string' ? (values[path] as string) : ''}
                        min={control.min}
                        max={control.max}
                        step={control.step === 0 ? 'any' : control.step}
                        disabled={disabled}
                        onChange={(event) => onChange(path, event.currentTarget.value)}
                    />
                    <FieldError errors={errors[path]} />
                </label>
            );
        case 'checkbox':
            return (
                <label className="image-draw-control">
                    <input
                        type="checkbox"
                        checked={values[path] === true}
                        disabled={disabled}
                        onChange={(event) => onChange(path, event.currentTarget.checked)}
                    />
                    <span>{control.label}</span>
                    <FieldError errors={errors[path]} />
                </label>
            );
        case 'text':
            return (
                <label className="image-draw-control">
                    <span>{control.label}</span>
                    <input
                        type="text"
                        value={typeof values[path] === 'string' ? (values[path] as string) : ''}
                        disabled={disabled}
                        onChange={(event) => onChange(path, event.currentTarget.value)}
                    />
                    <FieldError errors={errors[path]} />
                </label>
            );
        case 'select':
            return (
                <label className="image-draw-control">
                    <span>{control.label}</span>
                    <select
                        value={typeof values[path] === 'string' ? (values[path] as string) : ''}
                        disabled={disabled}
                        onChange={(event) => onChange(path, event.currentTarget.value)}
                    >
                        {control.options.map((option) => (
                            <option key={option.value} value={option.value}>
                                {option.label}
                            </option>
                        ))}
                    </select>
                    <FieldError errors={errors[path]} />
                </label>
            );
    }
}

/** The last presented frame, scaled up with hard pixel edges. */
function FrameCanvas({ frame }: { frame?: ImageDrawPlatformState['pixels'] }) {
    const canvas = React.useRef<HTMLCanvasElement>(null);
    React.useEffect(() => {
        const element = canvas.current;
        if (!element || !frame) return;
        element.width = frame.width;
        element.height = frame.height;
        const context = element.getContext('2d');
        if (!context) return;
        context.putImageData(
            new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height),
            0,
            0,
        );
    }, [frame]);
    const width = frame?.width ?? 32;
    const height = frame?.height ?? 24;
    return (
        <canvas
            ref={canvas}
            className="image-draw-canvas"
            width={width}
            height={height}
            aria-label="Drawn panel"
            style={{ width: width * 10, height: height * 10, imageRendering: 'pixelated' }}
        />
    );
}

export function ImageDrawView({
    state,
    status,
    schemas,
    start,
}: BrowserPlatformViewProps<ImageDrawPlatformState, ImageDrawPlatformEvent>) {
    const schema = configSchema(schemas);
    const model = React.useMemo(
        () => (schema ? formModel(schema.descriptor) : undefined),
        [schema?.descriptor],
    );
    const encodeInput = React.useMemo(
        () => (schema ? encoderFor(schema.runtime) : undefined),
        [schema?.runtime],
    );
    const [values, setValues] = React.useState<FormValues>(() =>
        model ? initialValues(model) : {},
    );
    const [errors, setErrors] = React.useState<Readonly<Record<string, readonly string[]>>>({});

    // A new descriptor (an automatic reload after the application changed) rebuilds the form but
    // keeps the values of fields that still exist (design decision 7).
    React.useEffect(() => {
        if (!model) return;
        setValues((previous) => rebaseValues(model, previous));
        setErrors({});
    }, [model]);

    const change = React.useCallback((path: string, value: FormValue) => {
        setValues((current) => ({ ...current, [path]: value }));
    }, []);

    const idle = status === 'idle';
    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        if (!model || !encodeInput) return;
        setErrors(encodeForm(model, values, encodeInput, start).errors);
    };

    return (
        <div className="platform-console image-draw">
            Hello here
            {JSON.stringify({model,values,errors,idle})}
            <ConsoleStatus status={status} exitStatus={state.exitStatus} />
            <div className="image-draw-pane">
                {model && (
                    <form className="image-draw-form" onSubmit={submit}>
                        <FormControlView
                            control={model}
                            path=""
                            values={values}
                            errors={errors}
                            onChange={change}
                            disabled={!idle}
                        />
                        <button type="submit" disabled={!idle || !encodeInput}>
                            Run
                        </button>
                    </form>
                )}
                <div className="image-draw-frames">
                    <FrameCanvas frame={state.pixels} />
                    {state.reports.length > 0 && (
                        <pre className="image-draw-reports" aria-label="Program reports">
                            {state.reports.join('\n')}
                        </pre>
                    )}
                </div>
            </div>
        </div>
    );
}

/** What the main-thread view registry registers for this package's manifest id. */
export const browserView: BrowserPlatformView<ImageDrawPlatformState, ImageDrawPlatformEvent> = {
    ...imageDrawPlatformReducer,
    label: 'Image draw',
    View: ImageDrawView,
};
