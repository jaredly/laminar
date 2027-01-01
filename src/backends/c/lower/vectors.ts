import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { countCopy } from './counters.ts';
import { drop, duplicate } from './ownership.ts';
import type { CLowering } from './module.ts';

/** `slice(start, end)`: a view of part of a vector's buffer. */
export function vectorSlice(low: CLowering, id: string): string {
    const { type } = low.names;
    const { cc } = low.code;
    return low.registry.vectorHelper(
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
}

/** `swapElements(~v, i, j)`: moves two elements, writing through the shared buffer. */
export function swapElements(low: CLowering, id: string, result: string): string {
    const { element } = low.layouts;
    const { type } = low.names;
    const { cc, zero } = low.code;
    return low.registry.vectorHelper(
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
}

/** `[:push:]` consumes the vector and appends, doubling the buffer when it is full. */
export function vectorPush(low: CLowering, id: string): string {
    const { element } = low.layouts;
    const { type, use } = low.names;
    const { cc } = low.code;
    return low.registry.vectorHelper(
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
                        ...countCopy(low, 'value.length * sizeof *elements'),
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
}

/** `vectorMove(~v, from, to)`: takes the element at `from` to `to`, shifting those between. */
export function vectorMove(low: CLowering, id: string): string {
    const { element } = low.layouts;
    const { type } = low.names;
    const { cc } = low.code;
    return low.registry.vectorHelper(
        'move',
        id,
        () => type(id),
        () => cText`${type(id)} value, int64_t from, int64_t to`,
        (body) => {
            // `memmove` is declared by <string.h>, which only programs with strings include.
            const header = '#include <string.h>';
            if (!low.registry.declarations.some((d) => typeof d === 'string' && d === header))
                low.registry.declarations.push(header);
            body.push(
                {
                    head: 'if (from < 0 || (uint64_t)from >= value.length || to < 0 || (uint64_t)to >= value.length)',
                    body: ['abort();'],
                },
                cc`${type(element(id))} held = value.elements[(size_t)from];`,
                {
                    head: 'if (from < to)',
                    body: [
                        'memmove(&value.elements[(size_t)from], &value.elements[(size_t)from + 1], (size_t)(to - from) * sizeof held);',
                    ],
                },
                {
                    head: 'else if (from > to)',
                    body: [
                        'memmove(&value.elements[(size_t)to + 1], &value.elements[(size_t)to], (size_t)(from - to) * sizeof held);',
                    ],
                },
                'value.elements[(size_t)to] = held;',
                'return value;',
            );
        },
    );
}

/** `[:reverse:]` consumes the vector and turns it round where it is. */
export function vectorReverse(low: CLowering, id: string): string {
    const { element } = low.layouts;
    const { type } = low.names;
    const { cc } = low.code;
    return low.registry.vectorHelper(
        'reverse',
        id,
        () => type(id),
        () => cText`${type(id)} value`,
        (body) =>
            body.push(
                {
                    head: 'for (size_t i = 0, j = value.length; i + 1 < j; i++)',
                    body: [
                        cc`${type(element(id))} held = value.elements[i];`,
                        'value.elements[i] = value.elements[--j];',
                        'value.elements[j] = held;',
                    ],
                },
                'return value;',
            ),
    );
}

/** `array(n, init)`: n deep copies of init; the last element takes init itself. */
export function vectorArray(low: CLowering, id: string): string {
    const { element } = low.layouts;
    const { type, use } = low.names;
    const { cc } = low.code;
    return low.registry.vectorHelper(
        'array',
        id,
        () => type(id),
        () => cText`int64_t length, ${type(element(id))} init`,
        (body) => {
            const none: Statement[] = [];
            drop(low, { expression: 'init', layout: element(id) }, none);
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
                    body: [cc`value.elements[i] = ${duplicate(low, 'init', element(id))};`],
                },
                ...countCopy(low, '(value.length - 1) * sizeof init'),
                'value.elements[value.length - 1] = init;',
                'return value;',
            );
        },
    );
}

/** Address of element `index`, trapping unless it is an integer in range. */
export function vectorAt(low: CLowering, id: string): string {
    const { element } = low.layouts;
    const { type } = low.names;
    return low.registry.vectorHelper(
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
}
