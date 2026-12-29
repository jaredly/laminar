import { importNode } from '../reachable.ts';
import { goText } from './code.ts';
import type { GoLowering } from './module.ts';
import { duplicate } from './ownership.ts';

/** `slice(start, end)`: part of a vector, capped so that growing it moves it. */
export function vectorSlice(low: GoLowering, id: string): string {
    const { type } = low.names;
    return low.registry.vectorHelper('slice', id, (name) => ({
        signature: goText`func ${name}(value ${type(id)}, start int64, end int64) ${type(id)}`,
        body: [
            {
                head: 'if start < 0 || end < start || end > int64(len(value))',
                body: ['panic("slice bounds out of range")'],
            },
            'return value[start:end:end]',
        ],
    }));
}

/** Traps unless a slice focus ends holding the view it began with. */
export function vectorUnsliced(low: GoLowering, id: string): string {
    const { type } = low.names;
    return low.registry.vectorHelper('unsliced', id, (name) => ({
        signature: goText`func ${name}(view ${type(id)}, original ${type(id)})`,
        body: [
            {
                head: 'if len(view) != len(original) || cap(view) != len(view) || (len(view) > 0 && &view[0] != &original[0])',
                body: ['panic("a slice view was replaced or resized")'],
            },
        ],
    }));
}

/** `swapElements(i, j, ~v)`: moves two elements, writing through the shared array. */
export function swapElements(low: GoLowering, id: string): string {
    const { type } = low.names;
    return low.registry.vectorHelper('swap', id, (name) => ({
        signature: goText`func ${name}(value ${type(id)}, i int64, j int64)`,
        body: ['value[i], value[j] = value[j], value[i]'],
    }));
}

/** `[:reverse:]` consumes the vector and turns it round where it is. */
export function vectorReverse(low: GoLowering, id: string): string {
    const { type } = low.names;
    return low.registry.vectorHelper('reverse', id, (name) => ({
        signature: goText`func ${name}(value ${type(id)}) ${type(id)}`,
        body: [
            {
                head: 'for i, j := 0, len(value)-1; i < j; i, j = i+1, j-1',
                body: ['value[i], value[j] = value[j], value[i]'],
            },
            'return value',
        ],
    }));
}

/** `writeBytes(path, ~bytes)` only reads the vector. */
export function writeBytes(low: GoLowering, id: string): string {
    const { type } = low.names;
    low.registry.hostImports.add('os');
    return low.registry.vectorHelper('write_bytes', id, (name) => ({
        signature: goText`func ${name}(path string, value ${type(id)})`,
        uses: [importNode('os')],
        body: [
            {
                head: 'if err := os.WriteFile(path, value, 0o644); err != nil',
                body: ['panic(err)'],
            },
        ],
    }));
}

/** `array(n, init)`: n deep copies of init; the last element takes init itself. */
export function vectorArray(low: GoLowering, id: string): string {
    const { element } = low.layouts;
    const { type } = low.names;
    const { go } = low.code;
    return low.registry.vectorHelper('array', id, (name) => ({
        signature: goText`func ${name}(length int64, init ${type(element(id))}) ${type(id)}`,
        uses: [importNode('math')],
        body: [
            {
                head: 'if length < 0 || length > math.MaxInt32',
                body: ['panic("array length must be a non-negative integer")'],
            },
            go`out := make(${type(id)}, int(length))`,
            {
                head: 'for i := range out',
                body: [
                    {
                        head: 'if i+1 == len(out)',
                        body: ['out[i] = init'],
                    },
                    { head: 'else', body: [go`out[i] = ${duplicate(low, 'init', element(id))}`] },
                ],
            },
            'return out',
        ],
    }));
}

/** Address of element `index`, trapping unless it is an integer in range. */
export function vectorAt(low: GoLowering, id: string): string {
    const { element } = low.layouts;
    const { type } = low.names;
    return low.registry.vectorHelper('at', id, (name) => ({
        signature: goText`func ${name}(value ${type(id)}, index int64) *${type(element(id))}`,
        body: [
            {
                head: 'if index < 0 || index >= int64(len(value))',
                body: ['panic("vector index out of bounds")'],
            },
            'return &value[int(index)]',
        ],
    }));
}
