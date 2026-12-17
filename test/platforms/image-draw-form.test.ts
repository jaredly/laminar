// Phase 6b of docs/plans/browser-platform-general.md: the `image-draw` form and view. The form
// model is unit-tested against the corpus descriptor that crosses the document summary, pinned to
// the standalone `host/ts-browser` product's builder (design decision 10), and driven through the
// same submit helper the view uses: a rejected value never starts a run.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
    configValue,
    encodeForm,
    formModel,
    initialValues,
    rebaseValues,
    type EncodeInput,
    type FormControl,
    type FormValues,
} from '@/examples/platforms/image-draw/host/browser/form.ts';
import { formModel as standaloneFormModel } from '@/examples/platforms/image-draw/host/ts-browser/form.ts';
import { imageDrawPlatformReducer } from '@/examples/platforms/image-draw/host/browser/state.ts';
import { browserPlatformView } from '@/web/browser-platform-views.tsx';
import { checkPlaygroundSource } from '@/web/platform.ts';
// Registers the bundled packages and the sibling application's modules.
import '@/web/bundled-platform-files.ts';
import { baseConfig } from './image-draw-corpus.ts';

// The application lives beside the platform package: an application and a platform must have
// separate package roots, and ordinary relative imports are only allowed inside the app's root.
const appPath = '/playground/platforms/image-draw-panel/panel.lm';
const appSource = readFileSync(
    new URL('../../examples/platforms/image-draw-panel/panel.lm', import.meta.url),
    'utf8',
);
const checked = checkPlaygroundSource(appSource, { path: appPath });
const schema = checked.schemas.find((one) => one.name === 'Config')!;
const descriptor = schema.descriptor;
const model = formModel(descriptor);

/** Evaluate the compiler's generated codec, exactly as the view does. */
function encoderFor(runtime: string): EncodeInput {
    return (
        new Function(`${runtime}\nreturn { encodeInput };`)() as {
            encodeInput: EncodeInput;
        }
    ).encodeInput;
}

const encodeInput = encoderFor(schema.runtime);

/** The corpus `defaults` configuration as form values. */
function corpusValues(): FormValues {
    const values: Record<string, string | boolean> = { ...initialValues(model) };
    for (const [field, color] of [
        ['background', baseConfig.background],
        ['foreground', baseConfig.foreground],
    ] as const)
        for (const [channel, byte] of Object.entries(color))
            values[`${field}.${channel}`] = String(byte);
    values.mode = baseConfig.mode;
    return values;
}

const byKey = (tree: FormControl) =>
    Object.fromEntries(
        (tree.kind === 'group' ? tree.controls : []).map((control) => [control.key, control]),
    );

describe('the image-draw form model', () => {
    it('resolves the sibling example application and its Config descriptor', () => {
        expect(checked.diagnostics).toEqual([]);
        expect(checked.platform).toBe(true);
        expect(checked.linkedEntry).toBe(true);
        expect(checked.hosted?.platform).toBe('local:image-draw');
        expect(checked.schemas.map((one) => one.name)).toEqual(['Config']);
        expect(model).toMatchObject({
            kind: 'group',
            key: 'config',
            label: 'Configuration',
        });
    });

    it('describes the controls from the descriptor and its doc comments', () => {
        const controls = byKey(model);
        expect(Object.keys(controls)).toEqual([
            'background',
            'foreground',
            'accent',
            'mode',
            'width',
            'height',
            'repeats',
            'border',
            'title',
        ]);
        expect(controls.background!.label).toBe('Canvas background.');
        expect((controls.background as Extract<FormControl, { kind: 'group' }>).controls).toEqual([
            {
                kind: 'number',
                key: 'r',
                label: 'Red channel.',
                scalar: 'U8',
                min: 0,
                max: 255,
                step: 1,
            },
            {
                kind: 'number',
                key: 'g',
                label: 'Green channel.',
                scalar: 'U8',
                min: 0,
                max: 255,
                step: 1,
            },
            {
                kind: 'number',
                key: 'b',
                label: 'Blue channel.',
                scalar: 'U8',
                min: 0,
                max: 255,
                step: 1,
            },
            {
                kind: 'number',
                key: 'a',
                label: 'Alpha channel.',
                scalar: 'U8',
                min: 0,
                max: 255,
                step: 1,
            },
        ]);
        expect(controls.accent).toMatchObject({
            kind: 'optional',
            label: 'Optional accent used every eleventh pixel.',
        });
        expect(controls.mode).toEqual({
            kind: 'select',
            key: 'mode',
            label: 'Pattern to draw.',
            options: [
                { value: 'Blocks', label: 'Checkerboard tiles.' },
                { value: 'Stripes', label: 'Diagonal stripes.' },
            ],
        });
        expect(controls.width).toMatchObject({
            kind: 'number',
            label: 'Panel width in pixels.',
            default: 16,
        });
        expect(controls.border).toMatchObject({ kind: 'checkbox', default: true });
        expect(controls.title).toMatchObject({ kind: 'text', default: 'image' });
    });

    it('is pinned to the standalone ts-browser product form model', () => {
        // The descriptor format is the compiler's; a change must keep both builders in step.
        expect(model).toEqual(standaloneFormModel(descriptor));
    });

    it('starts from declared defaults and an absent option', () => {
        expect(initialValues(model)).toEqual({
            'background.r': '',
            'background.g': '',
            'background.b': '',
            'background.a': '',
            'foreground.r': '',
            'foreground.g': '',
            'foreground.b': '',
            'foreground.a': '',
            'accent.$some': false,
            'accent.r': '',
            'accent.g': '',
            'accent.b': '',
            'accent.a': '',
            mode: 'Blocks',
            width: '16',
            height: '12',
            repeats: '1',
            border: true,
            title: 'image',
        });
    });

    it('rebuilds values for a new model, keeping the fields that still exist', () => {
        const next = rebaseValues(model, { width: '20', stale: 'dropped' });
        expect(next).toMatchObject({
            width: '20',
            height: '12',
            mode: 'Blocks',
            border: true,
        });
        expect(Object.hasOwn(next, 'stale')).toBe(false);
    });

    it('builds the plain object the encoder expects', () => {
        const explicitDefaults = {
            width: 16,
            height: 12,
            repeats: 1,
            border: true,
            title: 'image',
        };
        expect(configValue(model, corpusValues())).toEqual({
            ...baseConfig,
            ...explicitDefaults,
        });
        // An option is None unless its toggle says Some; then its value is the inner record.
        expect(
            configValue(model, {
                ...corpusValues(),
                'accent.$some': true,
                'accent.r': '250',
                'accent.g': '10',
                'accent.b': '20',
                'accent.a': '255',
            }),
        ).toEqual({
            ...baseConfig,
            ...explicitDefaults,
            accent: { tag: 'Some', value: { r: 250, g: 10, b: 20, a: 255 } },
        });
        // Text that does not parse passes through so the encoder reports `type`.
        expect(configValue(model, { ...corpusValues(), width: 'abc' })).toMatchObject({
            width: 'abc',
        });
    });
});

describe('the image-draw form submit', () => {
    it('starts a valid configuration with the canonical bytes', () => {
        const started: Uint8Array[] = [];
        const result = encodeForm(model, corpusValues(), encodeInput, (bytes) =>
            started.push(bytes),
        );
        expect(result).toEqual({ started: true, errors: {} });
        const canonical = encodeInput(baseConfig);
        if (!canonical.ok) throw new Error('the corpus configuration must encode');
        expect(started).toHaveLength(1);
        expect(started[0]).toEqual(canonical.bytes);
    });

    it('reports code:path for a rejected value and never starts the run', () => {
        for (const [field, value, expected] of [
            ['width', '300', 'integer-range:width'],
            ['mode', 'Wide', 'enum-case:mode'],
            ['width', 'abc', 'type:width'],
            ['background.b', '300', 'integer-range:background.b'],
        ] as const) {
            const started: Uint8Array[] = [];
            const result = encodeForm(
                model,
                { ...corpusValues(), [field]: value },
                encodeInput,
                (bytes) => started.push(bytes),
            );
            expect([field, result.started, started.length]).toEqual([field, false, 0]);
            expect(result.errors[field]).toEqual([expected]);
        }
    });

    it('starts with the new bytes after a rejected value is corrected', () => {
        const started: Uint8Array[] = [];
        const rejected = encodeForm(
            model,
            { ...corpusValues(), width: '300' },
            encodeInput,
            (bytes) => started.push(bytes),
        );
        expect(rejected.started).toBe(false);
        expect(started).toHaveLength(0);
        const accepted = encodeForm(
            model,
            { ...corpusValues(), width: '20' },
            encodeInput,
            (bytes) => started.push(bytes),
        );
        expect(accepted).toEqual({ started: true, errors: {} });
        expect(started).toHaveLength(1);
        const canonical = encodeInput({ ...baseConfig, width: 20 });
        if (!canonical.ok) throw new Error('the corrected configuration must encode');
        expect(started[0]).toEqual(canonical.bytes);
    });
});

describe('the image-draw browser view', () => {
    it('registers the Image draw label and the image-draw reducer', () => {
        const view = browserPlatformView('local:image-draw');
        expect(view?.label).toBe('Image draw');
        expect(view?.View).toBeDefined();
        expect(view?.reduce).toBe(imageDrawPlatformReducer.reduce);
        expect(view?.begin).toBe(imageDrawPlatformReducer.begin);
    });
});
