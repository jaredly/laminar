import { markReported, type ReportingDescriptor } from '@/src/reporting.ts';
/**
 * What emitted JavaScript calls `$`: the natives, in the linear IR's calling convention, and
 * the helpers that patterns need. A native that borrows a lens returns, as any function does,
 * its result and then what the lens holds in the end. One whose type says that it may throw
 * returns `Ok` of that, or `Raised` of the error and what the lens holds.
 *
 * Values are the reference evaluator's: `null` for unit, arrays for tuples and lists, an
 * `Int` as a wrapping `bigint`, a `Float` as a `number`, and tagged objects for the rest.
 */
import { BackendDiagnostic } from '@/src/backend/target.ts';
import {
    arrayResourceMessage,
    maxCollectionBytes,
    maxCollectionLength,
} from '@/src/resource-limits.ts';
import type { LinearNative } from '@/src/linear-ir/lower-linear.ts';
import { runtimeImportErrors } from '@/src/runtime-imports.ts';
import {
    charList,
    construct,
    equal,
    fieldNames,
    interpolated,
    list,
    mapItems,
    named,
    scalarFailure,
    scalarNative,
    scalarNativeNames,
    stringByteCount,
    stringCharCount,
    stringJoin,
    stringSplit,
    stringCompare,
    stringStripPrefix,
    type ScalarNativeName,
} from '@/src/runtime-values.ts';
import { nativeDefinition } from '@/src/definition-names.ts';

export type JsHost = {
    /** Where `write` and `print` go. */
    stdout?: (text: string) => void;
};

type Native = (...args: unknown[]) => unknown;
type Vector = { kind: 'vector'; items: unknown[] };
const vectorOf = (items: unknown[]): Vector => ({ kind: 'vector', items });

/**
 * A deep copy of data, including mutable vectors nested inside aggregates. A function can
 * be shared here because the checker forbids copying a closure with mutable captures.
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
    /**
     * What a native that may throw gives: what it returns, or the error, each followed by
     * what its lens parameter holds at the end.
     */
    const ok = (...results: unknown[]) => construct('Ok', results);
    const raised = (label: string, payload: unknown[], ...left: unknown[]) =>
        construct('Raised', [construct(label, payload), ...left]);
    const output = (operation: string, text: string): unknown => {
        if (!host.stdout) return trap('The host does not provide `stdout`');
        try {
            host.stdout(text);
        } catch (error) {
            if (error instanceof BackendDiagnostic) throw error;
            const message = error instanceof Error ? error.message : String(error);
            return raised('IoError', [
                recordOf([
                    ['message', message],
                    ['operation', operation],
                    ['resource', 'stdout'],
                ]),
            ]);
        }
        return ok(null);
    };
    const outside = (index: bigint, length: number): boolean =>
        index < 0n || index >= BigInt(length);
    const noElement = (index: bigint, length: number, vector: Vector) =>
        raised(
            'IndexOutOfBounds',
            [
                recordOf([
                    ['index', index],
                    ['length', BigInt(length)],
                ]),
            ],
            vector,
        );
    /** Whether the source can catch an error from this native, which its type says. */
    const scalar = (name: ScalarNativeName): Native => {
        const value = (args: unknown[]) => scalarNative(name, (n) => args[n], trap);
        if (!runtimeImportErrors(nativeDefinition(name)).length) return (...args) => value(args);
        return (...args) => {
            const failed = scalarFailure(name, (n) => args[n]);
            return failed ? raised(failed.label, failed.payload) : ok(value(args));
        };
    };
    const natives: Record<LinearNative, Native> = {
        ...(Object.fromEntries(scalarNativeNames.map((name) => [name, scalar(name)])) as Record<
            ScalarNativeName,
            Native
        >),
        dup: (focus) => [copy(focus), focus],
        charList: (text) => charList(text as string),
        stringCharCount: (text) => BigInt(stringCharCount(text as string)),
        stringByteCount: (text) => BigInt(stringByteCount(text as string)),
        stringSplit: (text, separator) => list(stringSplit(text as string, separator as string)),
        stringJoin: (parts, separator) => stringJoin(parts as string[], separator as string),
        stringCompare: (left, right) => BigInt(stringCompare(left as string, right as string)),
        stringStripPrefix: (text, prefix) => {
            const rest = stringStripPrefix(text as string, prefix as string);
            return rest === undefined ? construct('None', []) : construct('Some', [rest]);
        },
        panic: (message) => raised('Panic', [message]),
        assert: (condition) =>
            condition ? ok(null) : raised('AssertionFailed', ['The condition is false']),
        print: (text) => output('print', `${text as string}\n`),
        write: (text) => output('write', text as string),
        // A native whose result is a lens gives the focus and what puts it back. The
        // program is linear and shared reads copy their data, so a vector can change in place.
        fst: (pair) => {
            const [first, second] = pair as [unknown, unknown];
            return [first, (value: unknown) => [value, second]];
        },
        '[]': (index, vector) => {
            const { items } = vector as Vector;
            if (outside(index as bigint, items.length))
                return noElement(index as bigint, items.length, vector as Vector);
            const at = Number(index);
            return ok(items[at], (value: unknown) => {
                items[at] = value;
                return vector;
            });
        },
        slice: (vector, from, to) => {
            const { items } = vector as Vector;
            const start = from as bigint,
                end = to as bigint;
            if (start < 0n || end < start || end > BigInt(items.length))
                return raised(
                    'InvalidSlice',
                    [
                        recordOf([
                            ['start', start],
                            ['end', end],
                            ['length', BigInt(items.length)],
                        ]),
                    ],
                    vector,
                );
            // The elements, which go back when the view does.
            const view = vectorOf(items.slice(Number(start), Number(end)));
            const { length } = view.items;
            return ok(view, (value: unknown) => {
                if (value !== view || view.items.length !== length)
                    trap('A slice view was replaced or resized');
                view.items.forEach((item, n) => (items[Number(start) + n] = item));
                return vector;
            });
        },
        size: (vector) => [BigInt((vector as Vector).items.length), vector],
        swapElements: (vector, first, second) => {
            const { items } = vector as Vector;
            for (const index of [first, second] as bigint[])
                if (outside(index, items.length))
                    return noElement(index, items.length, vector as Vector);
            const i = Number(first),
                j = Number(second);
            [items[i], items[j]] = [items[j], items[i]];
            return ok(null, vector);
        },
        array: (count, value) => {
            const length = count as bigint;
            if (length < 0n) return raised('InvalidArrayLength', [length]);
            if (
                length > BigInt(maxCollectionLength) ||
                length > BigInt(Math.floor(maxCollectionBytes / 8))
            )
                return raised('ResourceLimit', [arrayResourceMessage]);
            return ok(vectorOf(Array.from({ length: Number(length) }, () => copy(value))));
        },
        '[::]': () => vectorOf([]),
        '[:reverse:]': (vector) => {
            (vector as Vector).items.reverse();
            return vector;
        },
        '[:pop:]': (vector) => {
            const { items } = vector as Vector;
            return items.length ? [items.pop(), vector] : trap('No element to take');
        },
        '[:push:]': (vector, value) => {
            (vector as Vector).items.push(value);
            return vector;
        },
        vectorPush: (vector, value) => {
            (vector as Vector).items.push(value);
            return [null, vector];
        },
        vectorTakeLast: (vector) => {
            const { items } = vector as Vector;
            return items.length ? [items.pop(), vector] : trap('No element to take');
        },
        vectorMove: (vector, from, to) => {
            const { items } = vector as Vector;
            if (outside(from as bigint, items.length) || outside(to as bigint, items.length))
                return trap('Vector index out of bounds');
            const [value] = items.splice(Number(from), 1);
            items.splice(Number(to), 0, value);
            return [null, vector];
        },
    };
    return {
        natives,
        trap,
        fatal: (diagnostic: import('@/src/typed-ir/typed-ir.ts').TrapDiagnostic): never => {
            throw new BackendDiagnostic(
                diagnostic.code,
                diagnostic.message,
                undefined,
                diagnostic.source,
            );
        },
        construct: (name: string, items: unknown[], reporting?: ReportingDescriptor) =>
            markReported(construct(name, items), reporting),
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
