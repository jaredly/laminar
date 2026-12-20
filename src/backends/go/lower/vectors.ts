import type { LowerContext } from './context.ts';
import { importNode } from '../reachable.ts';
import type { GoFunction } from '../syntax.ts';

/** Vector helpers: Go functions generated once per vector layout on first use. Moved verbatim out of `lowerGo`; `ctx` carries the closures these bodies read. */
export function vectorFamily(ctx: LowerContext) {
    const { type, element, go, goText, use, packageNames, addHelper, hostImports, copyValue } = ctx;
    /** Vector operations are Go functions generated once per vector layout on first use. */
    const vectorHelpers = new Map<string, string>();
    const vectorHelper = (kind: string, id: string, make: (name: string) => GoFunction): string => {
        const key = `${kind}:${id}`;
        const existing = vectorHelpers.get(key);
        if (existing) return use(existing);
        const name = packageNames.unique(`vector_${kind}_${type(id)}`);
        vectorHelpers.set(key, name);
        addHelper(name, () => make(name));
        return use(name);
    };
    /** `slice(start, end)`: part of a vector, capped so that growing it moves it. */
    const vectorSlice = (id: string): string =>
        vectorHelper('slice', id, (name) => ({
            signature: goText`func ${name}(value ${type(id)}, start int64, end int64) ${type(id)}`,
            body: [
                {
                    head: 'if start < 0 || end < start || end > int64(len(value))',
                    body: ['panic("slice bounds out of range")'],
                },
                'return value[start:end:end]',
            ],
        }));
    /** Traps unless a slice focus ends holding the view it began with. */
    const vectorUnsliced = (id: string): string =>
        vectorHelper('unsliced', id, (name) => ({
            signature: goText`func ${name}(view ${type(id)}, original ${type(id)})`,
            body: [
                {
                    head: 'if len(view) != len(original) || cap(view) != len(view) || (len(view) > 0 && &view[0] != &original[0])',
                    body: ['panic("a slice view was replaced or resized")'],
                },
            ],
        }));
    /** `swapElements(i, j, ~v)`: moves two elements, writing through the shared array. */
    const swapElements = (id: string): string =>
        vectorHelper('swap', id, (name) => ({
            signature: goText`func ${name}(value ${type(id)}, i int64, j int64)`,
            body: ['value[i], value[j] = value[j], value[i]'],
        }));
    /** `writeBytes(path, ~bytes)` only reads the vector. */
    const writeBytes = (id: string): string => {
        hostImports.add('os');
        return vectorHelper('write_bytes', id, (name) => ({
            signature: goText`func ${name}(path string, value ${type(id)})`,
            uses: [importNode('os')],
            body: [
                {
                    head: 'if err := os.WriteFile(path, value, 0o644); err != nil',
                    body: ['panic(err)'],
                },
            ],
        }));
    };

    const vectorArray = (id: string): string =>
        vectorHelper('array', id, (name) => ({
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
                        { head: 'else', body: [go`out[i] = ${copyValue('init', element(id))}`] },
                    ],
                },
                'return out',
            ],
        }));
    /** Address of element `index`, trapping unless it is an integer in range. */
    const vectorAt = (id: string): string =>
        vectorHelper('at', id, (name) => ({
            signature: goText`func ${name}(value ${type(id)}, index int64) *${type(element(id))}`,
            body: [
                {
                    head: 'if index < 0 || index >= int64(len(value))',
                    body: ['panic("vector index out of bounds")'],
                },
                'return &value[int(index)]',
            ],
        }));
    return {
        vectorHelper,
        vectorSlice,
        vectorUnsliced,
        swapElements,
        writeBytes,
        vectorArray,
        vectorAt,
    };
}
