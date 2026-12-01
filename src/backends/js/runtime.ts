/**
 * What emitted JavaScript calls `$`: the natives, in the linear IR's calling convention, and
 * the helpers that patterns need. A native that borrows a lens returns, as any function does,
 * its result and then what the lens holds in the end.
 *
 * Values are the reference evaluator's: `null` for unit, arrays for tuples and lists, an
 * `Int` as a wrapping `bigint`, a `Float` as a `number`, and tagged objects for the rest.
 */
import { BackendDiagnostic } from '../../backend/target.ts';
import type { LinearNative } from '../../linear-ir/lower-linear.ts';
import {
    construct,
    equal,
    scalarNative,
    scalarNativeNames,
    type ScalarNativeName,
} from '../../runtime-values.ts';

export type JsHost = {
    /** Where `write` and `print` go. */
    stdout?: (text: string) => void;
};

type Native = (...args: unknown[]) => unknown;

/** A deep copy of data. A function so far is a definition or a native, which is shared. */
const copy = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(copy);
    if (value && typeof value === 'object') {
        const tagged = value as { kind: string; items?: unknown[] };
        return tagged.items ? { ...tagged, items: tagged.items.map(copy) } : value;
    }
    return value;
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
    const scalar = (name: ScalarNativeName): Native => {
        return (...args) => scalarNative(name, (n) => args[n], fail);
    };
    const natives: Record<LinearNative, Native> = {
        ...(Object.fromEntries(scalarNativeNames.map((name) => [name, scalar(name)])) as Record<
            ScalarNativeName,
            Native
        >),
        dup: (focus) => [copy(focus), focus],
        panic: (message) => fail(`Panic: ${message as string}`),
        assert: (condition) => (condition ? null : fail('AssertionFailed: The condition is false')),
        print: (text) => output(`${text as string}\n`),
        write: (text) => output(text as string),
    };
    return {
        natives,
        trap,
        construct,
        equal,
        isNil: (value: unknown): boolean => Array.isArray(value) && value.length === 0,
        isCons: (value: unknown): boolean => Array.isArray(value) && value.length > 0,
        isVariant: (value: unknown, name: string, arity: number): boolean => {
            const v = value as { kind?: string; name?: string; items: unknown[] } | null;
            return v?.kind === 'variant' && v.name === name && v.items.length === arity;
        },
    };
}
export type JsRuntime = ReturnType<typeof createRuntime>;
