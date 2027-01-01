import { displayChar, displayFloat, displayValue } from '@/src/frontend/display.ts';
import { outOfMemoryPrefix } from '@/src/resource-limits.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { parseRun } from '@/src/backend/protocol.ts';
import { encodeNumber } from '@/src/typed-ir/typed-ir.ts';

/**
 * A standalone entry's value as `runWasmValue` decodes it. `Int` and the unsigned words are
 * `bigint` (so 64-bit values are exact), `Float` is a `number` including `-0`, `NaN` and the
 * infinities, `Char`, `String` and an opaque type's `<name>` display are strings, unit is
 * `null`, tuples, records, lists and vectors are arrays, a constructor is a variant object and
 * a callable is `{ kind: 'function' }`. The shapes `formatReplValue` already displays.
 */
export type WasmValue =
    | null
    | boolean
    | string
    | bigint
    | number
    | WasmValue[]
    | { kind: 'variant'; name: string; items: WasmValue[] }
    | { kind: 'function' };

/** The default bound on one entry's encoded result, separate from stdout and Wasm memory. */
export const defaultMaxResultBytes = 1 << 20;

type Host = {
    entry?: number;
    seed?: number;
    stdin?: () => string;
    /** Receives raw program output as it is written, even if execution later traps. */
    write: (fragment: string) => void;
    /** Present only for single-value modules: collects the bracketed result. */
    result?: { maxBytes: number };
};

type Executed = { instance: WebAssembly.Instance; status?: number; committed?: string };

/** Instantiate, run `main` once and translate every failure into a `BackendDiagnostic`. */
function execute(bytes: Uint8Array<ArrayBuffer>, host: Host): Executed {
    let trapCode: number | undefined, memory: WebAssembly.Memory;
    const string = (p: number, n: number) =>
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
            new Uint8Array(memory.buffer, p, n),
        );
    let module: WebAssembly.Module;
    try {
        module = new WebAssembly.Module(bytes);
    } catch (error) {
        throw new BackendDiagnostic('wasm-validate', String(error));
    }
    const imported = WebAssembly.Module.imports(module).some((i) => i.name === 'result_begin');
    if (imported !== !!host.result)
        throw new BackendDiagnostic(
            'wasm-result',
            imported
                ? 'This module reports a single value; run it with runWasmValue'
                : 'This module does not report a single value; run it with runWasm',
        );
    const trapSections = WebAssembly.Module.customSections(module, 'laminar.traps');
    const diagnostics = trapSections.length
        ? (JSON.parse(new TextDecoder().decode(trapSections[0])) as {
              code: string;
              message: string;
              source?: { file: string; span: { start: number; end: number } };
          }[])
        : [];
    let instance: WebAssembly.Instance;
    const formatted = (value: string): number => {
        const bytes = new TextEncoder().encode(value);
        const allocate = instance.exports.allocate as (size: number) => number;
        const ptr = allocate(bytes.length),
            result = allocate(8);
        new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
        const view = new DataView(memory.buffer);
        view.setUint32(result, ptr, true);
        view.setUint32(result + 4, bytes.length, true);
        return result;
    };

    /** A console failure of the host, as the string that the program's `IoError` holds. */
    const consoleFailure = (error: unknown): number => {
        if (error instanceof BackendDiagnostic) throw error;
        return formatted(error instanceof Error ? error.message : String(error));
    };

    // The result channel: output between the brackets is the value, everything else is stdout.
    // Nothing is committed until `result_end`, so a trap mid-print leaves no partial value.
    let sink = host.write,
        pending: string[] = [],
        size = 0,
        committed: string | undefined,
        overflow: BackendDiagnostic | undefined;
    const limit = host.result?.maxBytes ?? 0;
    const tooLarge = () =>
        (overflow = new BackendDiagnostic(
            'wasm-result-too-large',
            `The result is larger than the ${limit}-byte limit for a returned value`,
        ));
    const collect = (fragment: string) => {
        size += fragment.length;
        if (size > limit) throw tooLarge();
        pending.push(fragment);
    };
    const quoted = (p: number, n: number) => {
        // A string's UTF-8 length bounds its characters from below; refuse before copying it.
        if (size + n > limit) throw tooLarge();
        return JSON.stringify(string(p, n));
    };
    const shown: string[] = [];
    const tagged = (kind: string, value: string) => `{"$":"${kind}","v":"${value}"}`;
    const float = (n: number) => tagged('f', Object.is(n, -0) ? '-0' : String(n));
    const numeric = host.result
        ? {
              print_number: (n: number) => collect(float(n)),
              print_int: (n: bigint) => collect(tagged('i', n.toString())),
              print_word: (n: bigint, bits: number) =>
                  collect(tagged('i', BigInt.asUintN(bits, n).toString())),
              print_char: (n: number) => collect(JSON.stringify(String.fromCodePoint(n))),
              print_string: (p: number, n: number) => collect(quoted(p, n)),
          }
        : {
              print_number: (n: number) => host.write(JSON.stringify(encodeNumber(n))),
              print_int: (n: bigint) => host.write(n.toString()),
              print_word: (n: bigint, bits: number) =>
                  host.write(BigInt.asUintN(bits, n).toString()),
              print_char: (n: number) => host.write(JSON.stringify(String.fromCodePoint(n))),
              print_string: (p: number, n: number) => host.write(JSON.stringify(string(p, n))),
          };
    try {
        instance = new WebAssembly.Instance(module, {
            laminar: {
                // An end of input is the empty line. A failure is its message, with the low bit.
                read_line: () => {
                    let line: string;
                    try {
                        line = host.stdin?.() ?? '';
                    } catch (error) {
                        return consoleFailure(error) | 1;
                    }
                    return formatted(line);
                },
                ...numeric,
                write_string: (p: number, n: number, newline: number) => {
                    const text = string(p, n) + (newline ? '\n' : '');
                    try {
                        sink(text);
                    } catch (error) {
                        return consoleFailure(error);
                    }
                    return 0;
                },
                string_equal: (p: number, n: number, q: number, m: number) =>
                    Number(string(p, n) === string(q, m)),
                format_number: (n: number) => formatted(String(n)),
                format_int: (n: bigint) => formatted(String(n)),
                format_word: (n: bigint) => formatted(String(BigInt.asUintN(64, n))),
                format_char: (n: number) => formatted(String.fromCodePoint(n)),
                quote_string: (p: number, n: number) => formatted(JSON.stringify(string(p, n))),
                // An assertion's operands, spelled as the reference evaluator spells them.
                display_text: (p: number, n: number) => void shown.push(string(p, n)),
                display_quoted: (p: number, n: number) =>
                    void shown.push(displayValue(string(p, n), true)),
                display_char: (n: number) => void shown.push(displayChar(String.fromCodePoint(n))),
                display_float: (n: number) => void shown.push(displayFloat(n)),
                display_int: (n: bigint) => void shown.push(String(n)),
                display_word: (n: bigint) => void shown.push(String(BigInt.asUintN(64, n))),
                display_finish: () => formatted(shown.splice(0).join('')),
                remainder: (a: number, b: number) => a % b,
                sin: Math.sin,
                cos: Math.cos,
                putchar: (n: number) => sink(String.fromCodePoint(n)),
                trap: (code: number) => {
                    trapCode = code;
                },
                result_begin: () => {
                    if (committed !== undefined || sink !== host.write)
                        throw new Error('A single-value module reported more than one result');
                    sink = collect;
                },
                result_end: () => {
                    sink = host.write;
                    committed = pending.join('');
                    pending = [];
                },
            },
        });
        memory = instance.exports.memory as WebAssembly.Memory;
        const rng = instance.exports.rng as WebAssembly.Global | undefined;
        if (rng && host.seed !== undefined) rng.value = host.seed >>> 0 || 2463534242;
        const status = (instance.exports.main as (entry?: number) => number | undefined)(
            host.entry,
        );
        return { instance, status, committed };
    } catch (error) {
        if (overflow) throw overflow;
        const diagnostic = trapCode === undefined ? undefined : diagnostics[trapCode - 10];
        throw new BackendDiagnostic(
            'wasm-runtime',
            `${String(error)}${trapCode === undefined ? '' : ` (Laminar trap ${trapCode})`}${trapCode === 1 ? `: ${outOfMemoryPrefix}a heap allocation` : ''}${diagnostic ? `: ${diagnostic.code}: ${diagnostic.message}` : ''}`,
            undefined,
            diagnostic?.source,
        );
    }
}

/**
 * Browser-safe execution; no filesystem, subprocess, compiler or evaluator. This is the legacy
 * test/CLI protocol: every fragment is retained in `text` and the result is split out of it.
 */
export function runWasm(
    bytes: Uint8Array<ArrayBuffer>,
    options: {
        entry?: number;
        seed?: number;
        stdin?: () => string;
        /** Receives raw output as it is written, even if execution later traps. */
        stdout?: (fragment: string) => void;
    } = {},
): {
    results: unknown[];
    output: string;
    text: string;
    instance: WebAssembly.Instance;
    status?: number;
} {
    let text = '';
    const { instance, status } = execute(bytes, {
        ...options,
        write: (fragment) => {
            text += fragment;
            options.stdout?.(fragment);
        },
    });
    if (status !== undefined) return { results: [], output: text, text, instance, status };
    try {
        return { ...parseRun(text), text, instance };
    } catch (error) {
        throw new BackendDiagnostic('wasm-result', `${String(error)}\nOutput: ${text}`);
    }
}

/**
 * Run an `exitCode` module. Stdout streams to the callback and is not retained, so output of any
 * size costs no memory here. Returns the exit status.
 */
export function runWasmStatus(
    bytes: Uint8Array<ArrayBuffer>,
    options: {
        seed?: number;
        stdin?: () => string;
        stdout?: (fragment: string) => void;
    } = {},
): { status: number; instance: WebAssembly.Instance } {
    const { instance, status } = execute(bytes, {
        ...options,
        write: options.stdout ?? (() => {}),
    });
    if (status === undefined)
        throw new BackendDiagnostic('wasm-result', 'This module does not return an exit status');
    return { status, instance };
}

/**
 * Run a `singleValue` module. Stdout streams to the callback and is not retained; the one
 * returned value is collected separately, bounded by `maxResultBytes`, and decoded exactly once
 * after the entry completes. A trap, or a result over the bound, throws a `BackendDiagnostic`
 * and yields no value (`wasm-runtime`, `wasm-result-too-large`).
 */
export function runWasmValue(
    bytes: Uint8Array<ArrayBuffer>,
    options: {
        seed?: number;
        stdin?: () => string;
        stdout?: (fragment: string) => void;
        maxResultBytes?: number;
    } = {},
): { value: WasmValue; instance: WebAssembly.Instance } {
    const { instance, committed } = execute(bytes, {
        ...options,
        write: options.stdout ?? (() => {}),
        result: { maxBytes: options.maxResultBytes ?? defaultMaxResultBytes },
    });
    if (committed === undefined)
        throw new BackendDiagnostic('wasm-result', 'The module returned no result');
    try {
        return { value: decodeWasmValue(committed), instance };
    } catch (error) {
        throw new BackendDiagnostic('wasm-result', String(error));
    }
}

/** Decode one bracketed result. Only the printer's own tagged objects carry a `$` key. */
export function decodeWasmValue(text: string): WasmValue {
    return JSON.parse(text, (_key, value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value) || !('$' in value))
            return value;
        const tag = value as { $: string; v?: string };
        if (tag.$ === 'function') return { kind: 'function' };
        if (typeof tag.v !== 'string') throw new Error(`Malformed result tag ${tag.$}`);
        if (tag.$ === 'i') return BigInt(tag.v);
        if (tag.$ === 'f') return Number(tag.v);
        throw new Error(`Unknown result tag ${tag.$}`);
    });
}
