import type { JsonHost } from '../../laminar_generated/bindings.js';

// JSON.parse visits children first. Use the source context to preserve numeric literals
// when available. Older engines provide the parsed JavaScript number.
export function parseJson(text: string): JsonHost {
    return JSON.parse(text, (_key, value, context?: { source?: string }): JsonHost => {
        if (value === null) return { tag: 'Null' };
        if (typeof value === 'string') return { tag: 'Text', items: [value] };
        if (typeof value === 'boolean') return { tag: 'Bool', items: [value] };
        if (typeof value === 'number') {
            if (context?.source === undefined && !Number.isFinite(value))
                throw SyntaxError('Missing exact number source');
            return { tag: 'Number', items: [context?.source ?? String(value)] };
        }
        if (Array.isArray(value)) return { tag: 'Array', items: [value] };
        return {
            tag: 'Object',
            items: [Object.entries<JsonHost>(value).map(([key, value]) => ({ key, value }))],
        };
    });
}

export function printJson(value: JsonHost): string {
    switch (value.tag) {
        case 'Null':
            return 'null';
        case 'Text':
        case 'Bool':
            return JSON.stringify(value.items[0]);
        case 'Number': {
            const digits = value.items[0];
            if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(digits))
                throw SyntaxError('Invalid JSON number');
            return digits;
        }
        case 'Array':
            return `[${value.items[0].map(printJson).join(',')}]`;
        case 'Object':
            return `{${value.items[0].map(({ key, value }) => `${JSON.stringify(key)}:${printJson(value)}`).join(',')}}`;
    }
}
