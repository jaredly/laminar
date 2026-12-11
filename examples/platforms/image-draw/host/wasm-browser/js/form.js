// Describe the configuration form from the generated schema descriptor. This mirrors
// `formModel` in the ts-browser module so both browser products expose the same controls; layout
// stays the page's concern.
const INTEGER_RANGES = { U8: [0, 255], U32: [0, 4294967295] };

const control = (key, label, shape, fallback) => {
    switch (shape.kind) {
        case 'record':
            return {
                kind: 'group',
                key,
                label,
                controls: shape.fields.map((f) =>
                    control(f.key, f.description ?? f.key, f.shape, f.default),
                ),
            };
        case 'option':
            return { kind: 'optional', key, label, control: control(key, label, shape.inner) };
        case 'enum':
            return {
                kind: 'select',
                key,
                label,
                options: shape.cases.map((c) => ({
                    value: c.name,
                    label: c.description ?? c.name,
                })),
            };
        default: {
            const name = shape.name;
            if (name === 'Bool')
                return {
                    kind: 'checkbox',
                    key,
                    label,
                    ...(fallback ? { default: fallback.value } : {}),
                };
            if (name === 'String')
                return {
                    kind: 'text',
                    key,
                    label,
                    ...(fallback ? { default: fallback.value } : {}),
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

export const formModelFor = (descriptor) => control('config', 'Configuration', descriptor);
