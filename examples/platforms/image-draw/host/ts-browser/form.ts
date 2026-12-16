// Describe the configuration form from the generated schema descriptor. This is the standalone
// `ts-browser` product's copy of the playground's `host/browser/form.ts` builder, kept free of
// `laminar_generated` imports so a test can load it directly and pin both control trees.
// `index.ts` supplies the generated `descriptor`.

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
export function formModel(descriptor: unknown): FormControl {
    return control('config', 'Configuration', descriptor as Shape);
}
