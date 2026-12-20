import { Declaration } from '@/src/backend/reachable.ts';
import type { Statement } from '../syntax.ts';
import type { LowerContext } from './context.ts';

/**
 * Vector helpers: C functions generated once per vector layout on first use. Moved verbatim
 * out of `lowerC`; `ctx` carries the closures and state these bodies read.
 */
export function vectorFamily(ctx: LowerContext) {
    const {
        use,
        spelling,
        type,
        element,
        cc,
        cText,
        zero,
        refs,
        declarations,
        helpers,
        usesImport,
        drop,
        duplicate,
    } = ctx;
    /** Vector operations are C functions generated once per vector layout on first use. */
    const vectorHelpers = new Map<string, string>();
    const vectorHelper = (
        kind: string,
        id: string,
        result: () => string,
        parameters: () => string,
        generate: (body: Statement[]) => void,
    ): string => {
        const key = cText`${kind}:${id}`;
        const existing = vectorHelpers.get(key);
        if (existing) return use(existing);
        const name = cText`vector_${kind}_${spelling(id)}`;
        vectorHelpers.set(key, name);
        use(name);
        // The signature's types are the helper's, not its first caller's.
        refs.within(name, () => {
            const returned = result();
            const signature = cText`${returned}${returned.endsWith('*') ? '' : ' '}${name}(${parameters()})`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = [];
            generate(body);
            helpers.push({ name, signature, body });
        });
        return name;
    };
    /**
     * A `slice` focus is a vector whose capacity says its elements belong to another, so
     * freeing one traps: that happens only when the view is replaced. The checker refuses
     * every way to move a view out. Programs without `slice` have no such vector.
     */
    const slices = usesImport('slice');
    /** `slice(start, end)`: a view of part of a vector's buffer. */
    const vectorSlice = (id: string): string =>
        vectorHelper(
            'slice',
            id,
            () => type(id),
            () => cText`${type(id)} value, int64_t start, int64_t end`,
            (body) =>
                body.push(
                    {
                        head: 'if (start < 0 || end < start || (uint64_t)end > value.length)',
                        body: ['abort();'],
                    },
                    cc`${type(id)} view = {0};`,
                    {
                        head: 'if (value.elements)',
                        body: ['view.elements = value.elements + start;'],
                    },
                    'view.length = (size_t)(end - start);',
                    'view.capacity = SIZE_MAX;',
                    'return view;',
                ),
        );
    /** `swapElements(i, j, ~v)`: moves two elements, writing through the shared buffer. */
    const swapElements = (id: string, result: string): string =>
        vectorHelper(
            'swap',
            id,
            () => type(result),
            () => cText`${type(id)} value, int64_t i, int64_t j`,
            (body) =>
                body.push(
                    {
                        head: 'if (i < 0 || (uint64_t)i >= value.length || j < 0 || (uint64_t)j >= value.length)',
                        body: ['abort();'],
                    },
                    cc`${type(element(id))} held = value.elements[(size_t)i];`,
                    'value.elements[(size_t)i] = value.elements[(size_t)j];',
                    'value.elements[(size_t)j] = held;',
                    cc`return ${zero(result)};`,
                ),
        );
    /** `[:push:]` consumes the vector and appends, doubling the buffer when it is full. */
    const vectorPush = (id: string): string =>
        vectorHelper(
            'push',
            id,
            () => type(id),
            () => cText`${type(id)} value, ${type(element(id))} item`,
            (body) =>
                body.push(
                    {
                        head: 'if (value.length == value.capacity)',
                        body: [
                            // Doubling the byte count must not wrap around.
                            {
                                head: 'if (value.capacity > SIZE_MAX / 2 / sizeof item)',
                                body: [cc`${use('laminar_out_of_memory')}("vector growth");`],
                            },
                            'size_t capacity = value.capacity ? value.capacity * 2 : 4;',
                            cc`${type(element(id))} *elements = ${use('allocate_context')}(capacity * sizeof *elements);`,
                            {
                                head: 'for (size_t i = 0; i < value.length; i++)',
                                body: ['elements[i] = value.elements[i];'],
                            },
                            {
                                head: 'if (value.elements)',
                                body: [cc`${use('release_context')}(value.elements);`],
                            },
                            'value.elements = elements;',
                            'value.capacity = capacity;',
                        ],
                    },
                    'value.elements[value.length++] = item;',
                    'return value;',
                ),
        );
    /** `array(n, init)`: n deep copies of init; the last element takes init itself. */
    const vectorArray = (id: string): string =>
        vectorHelper(
            'array',
            id,
            () => type(id),
            () => cText`int64_t length, ${type(element(id))} init`,
            (body) => {
                const none: Statement[] = [];
                drop({ expression: 'init', layout: element(id) }, none);
                body.push(
                    {
                        head: 'if (length < 0 || (uint64_t)length > SIZE_MAX / sizeof init)',
                        body: ['abort();'],
                    },
                    cc`${type(id)} value = {0};`,
                    { head: 'if (length == 0)', body: [...none, 'return value;'] },
                    'value.length = value.capacity = (size_t)length;',
                    cc`value.elements = ${use('allocate_context')}(value.length * sizeof *value.elements);`,
                    {
                        head: 'for (size_t i = 0; i + 1 < value.length; i++)',
                        body: [cc`value.elements[i] = ${duplicate('init', element(id))};`],
                    },
                    'value.elements[value.length - 1] = init;',
                    'return value;',
                );
            },
        );
    /** Address of element `index`, trapping unless it is an integer in range. */
    const vectorAt = (id: string): string =>
        vectorHelper(
            'at',
            id,
            () => cText`${type(element(id))} *`,
            () => cText`${type(id)} value, int64_t index`,
            (body) =>
                body.push(
                    {
                        head: 'if (index < 0 || (uint64_t)index >= value.length)',
                        body: ['abort();'],
                    },
                    'return &value.elements[(size_t)index];',
                ),
        );
    return {
        vectorHelper,
        slices,
        vectorSlice,
        swapElements,
        vectorPush,
        vectorArray,
        vectorAt,
    };
}
