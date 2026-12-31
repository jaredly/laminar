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

/** `swapElements(~v, i, j)`: moves two elements, writing through the shared array. */
export function swapElements(low: GoLowering, id: string): string {
    const { type } = low.names;
    return low.registry.vectorHelper('swap', id, (name) => ({
        signature: goText`func ${name}(value ${type(id)}, i int64, j int64)`,
        body: ['value[i], value[j] = value[j], value[i]'],
    }));
}

/** `vectorMove(~v, from, to)`: takes the element at `from` to `to`, shifting those between. */
export function vectorMove(low: GoLowering, id: string): string {
    const { type } = low.names;
    return low.registry.vectorHelper('move', id, (name) => ({
        signature: goText`func ${name}(value ${type(id)}, from int64, to int64) ${type(id)}`,
        body: [
            'held := value[from]',
            { head: 'if from < to', body: ['copy(value[from:to], value[from+1:to+1])'] },
            { head: 'if from > to', body: ['copy(value[to+1:from+1], value[to:from])'] },
            'value[to] = held',
            'return value',
        ],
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
