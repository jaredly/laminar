/**
 * What emitted JavaScript calls `$`: the natives, in the linear IR's calling convention, and
 * the helpers that patterns need. A native that borrows a lens returns, as any function does,
 * its result and then what the lens holds in the end.
 *
 * Values are the reference evaluator's: `null` for unit, arrays for tuples and lists, an
 * `Int` as a wrapping `bigint`, a `Float` as a `number`, and tagged objects for the rest.
 */
import { BackendDiagnostic } from '../../backend/target.ts';
import {
    arrayResourceMessage,
    maxCollectionBytes,
    maxCollectionLength,
} from '../../resource-limits.ts';
import type { LinearNative } from '../../linear-ir/lower-linear.ts';
import {
    charList,
    construct,
    equal,
    fieldNames,
    interpolated,
    mapItems,
    named,
    scalarNative,
    scalarNativeNames,
    type ScalarNativeName,
} from '../../runtime-values.ts';

export type JsHost = {
    /** Where `write` and `print` go. */
    stdout?: (text: string) => void;
};

type Native = (...args: unknown[]) => unknown;
type Vector = { kind: 'vector'; items: unknown[] };
const vectorOf = (items: unknown[]): Vector => ({ kind: 'vector', items });

/**
 * A deep copy of data. A function is shared, which is sound only because the checker, in
 * pure mode, refuses to copy a value that holds one.
 */
const copy = (value: unknown): unknown => {
    if (Array.isArray(value)) return mapItems(value, copy);
    if (value && typeof value === 'object') {
        const tagged = value as { kind: string; items?: unknown[] };
        return tagged.items ? { ...tagged, items: tagged.items.map(copy) } : value;
    }
    return value;
};

/** The fields of a record, by name. A tuple or list, which has no names, is not one. */
const entries = (value: unknown): [string, unknown][] | undefined => {
    const names = Array.isArray(value) ? fieldNames.get(value) : undefined;
    return names?.map((name, n) => [name, (value as unknown[])[n]]);
};
/** A record of these fields, which it holds in name order. */
const recordOf = (fields: [string, unknown][]): unknown[] => {
    const sorted = [...fields].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return named(
        sorted.map(([, value]) => value),
        sorted.map(([name]) => name),
    );
};
const hasFields = (value: unknown, names: readonly string[]): boolean => {
    const held = Array.isArray(value) ? fieldNames.get(value) : undefined;
    return !!held && names.every((name) => held.includes(name));
};

export function createRuntime(host: JsHost = {}) {
    const trap = (message: string): never => {
        throw new BackendDiagnostic('linear-runtime', message);
    };
    /** A failure the source could catch, which here ends the run. */
    const fail = (message: string): never =>
        trap(`${message}. The linear backend cannot catch errors yet`);
    const output = (text: string): null => {
        if (!host.stdout) return trap('The host does not provide `stdout`');
        try {
            host.stdout(text);
        } catch (error) {
            return fail((error as Error).message);
        }
        return null;
    };
    /** An index into `length` elements. */
    const within = (index: bigint, length: number): number =>
        index >= 0n && index < BigInt(length)
            ? Number(index)
            : fail(`IndexOutOfBounds: ${index} of ${length} elements`);
    const scalar = (name: ScalarNativeName): Native => {
        return (...args) => scalarNative(name, (n) => args[n], fail);
    };
    const natives: Record<LinearNative, Native> = {
        ...(Object.fromEntries(scalarNativeNames.map((name) => [name, scalar(name)])) as Record<
            ScalarNativeName,
            Native
        >),
        dup: (focus) => [copy(focus), focus],
        charList: (text) => charList(text as string),
        panic: (message) => fail(`Panic: ${message as string}`),
        assert: (condition) => (condition ? null : fail('AssertionFailed: The condition is false')),
        print: (text) => output(`${text as string}\n`),
        write: (text) => output(text as string),
        // A native whose result is a lens gives the focus and what puts it back. The
        // program is linear, so nothing else holds a vector, and each is changed in place.
        fst: (pair) => {
            const [first, second] = pair as [unknown, unknown];
            return [first, (value: unknown) => [value, second]];
        },
        '[]': (index, vector) => {
            const { items } = vector as Vector;
            const at = within(index as bigint, items.length);
            return [
                items[at],
                (value: unknown) => {
                    items[at] = value;
                    return vector;
                },
            ];
        },
        slice: (from, to, vector) => {
            const { items } = vector as Vector;
            const start = from as bigint,
                end = to as bigint;
            if (start < 0n || end < start || end > BigInt(items.length))
                return fail(`InvalidSlice: ${start} to ${end} of ${items.length} elements`);
            // The elements, which go back when the view does.
            const view = vectorOf(items.slice(Number(start), Number(end)));
            const { length } = view.items;
            return [
                view,
                (value: unknown) => {
                    if (value !== view || view.items.length !== length)
                        trap('A slice view was replaced or resized');
                    view.items.forEach((item, n) => (items[Number(start) + n] = item));
                    return vector;
                },
            ];
        },
        size: (vector) => [BigInt((vector as Vector).items.length), vector],
        swapElements: (first, second, vector) => {
            const { items } = vector as Vector;
            const i = within(first as bigint, items.length),
                j = within(second as bigint, items.length);
            [items[i], items[j]] = [items[j], items[i]];
            return [null, vector];
        },
        array: (count, value) => {
            const length = count as bigint;
            if (length < 0n) return fail(`InvalidArrayLength: ${length}`);
            if (
                length > BigInt(maxCollectionLength) ||
                length > BigInt(Math.floor(maxCollectionBytes / 8))
            )
                return fail(`ResourceLimit: ${arrayResourceMessage}`);
            return vectorOf(Array.from({ length: Number(length) }, () => copy(value)));
        },
        '[::]': () => vectorOf([]),
        '[:push:]': (vector, value) => {
            (vector as Vector).items.push(value);
            return vector;
        },
    };
    return {
        natives,
        trap,
        construct,
        equal,
        show: interpolated,
        /** The fields `names` have the values at the same positions, besides those of `rest`. */
        record: (names: string[], values: unknown[], ...rest: unknown[]): unknown[] => {
            const fields = names.map((name, n): [string, unknown] => [name, values[n]]);
            for (const other of rest)
                for (const [name, value] of entries(other) ?? trap('Spread of a non-record')) {
                    // Keeping either value would lose the other.
                    if (names.includes(name)) trap(`A record is given the field ${name} twice`);
                    fields.push([name, value]);
                }
            return recordOf(fields);
        },
        hasFields,
        /** Whether a record has exactly the fields `names`. */
        isRecord: (value: unknown, names: string[]): boolean =>
            hasFields(value, names) && fieldNames.get(value as unknown[])!.length === names.length,
        field: (value: unknown, name: string): unknown =>
            (value as unknown[])[fieldNames.get(value as unknown[])!.indexOf(name)],
        without: (value: unknown, names: string[]): unknown[] =>
            recordOf(entries(value)!.filter(([name]) => !names.includes(name))),
        isNil: (value: unknown): boolean => Array.isArray(value) && value.length === 0,
        isCons: (value: unknown): boolean => Array.isArray(value) && value.length > 0,
        isVariant: (value: unknown, name: string, arity: number): boolean => {
            const v = value as { kind?: string; name?: string; items: unknown[] } | null;
            return v?.kind === 'variant' && v.name === name && v.items.length === arity;
        },
    };
}
export type JsRuntime = ReturnType<typeof createRuntime>;
