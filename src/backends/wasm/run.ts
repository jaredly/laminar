import { BackendDiagnostic } from '../../backend/target.ts';
import { parseRun } from '../../backend/protocol.ts';
import { encodeNumber } from '../../typed-ir/typed-ir.ts';
/** Browser-safe execution; no filesystem, subprocess, compiler or evaluator. */
export function runWasm(
    bytes: Uint8Array<ArrayBuffer>,
    options: { entry?: number; seed?: number } = {},
): {
    results: unknown[];
    output: string;
    text: string;
    instance: WebAssembly.Instance;
    status?: number;
} {
    let text = '',
        trapCode: number | undefined,
        memory: WebAssembly.Memory;
    const string = (p: number, n: number) =>
        new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(memory.buffer, p, n));
    let module: WebAssembly.Module;
    try {
        module = new WebAssembly.Module(bytes);
    } catch (error) {
        throw new BackendDiagnostic('wasm-validate', String(error));
    }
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
    try {
        instance = new WebAssembly.Instance(module, {
            laminar: {
                print_number: (n: number) => {
                    text += JSON.stringify(encodeNumber(n));
                },
                print_int: (n: bigint) => {
                    text += n.toString();
                },
                print_word: (n: bigint, bits: number) => {
                    text += BigInt.asUintN(bits, n).toString();
                },
                print_char: (n: number) => {
                    text += JSON.stringify(String.fromCodePoint(n));
                },
                print_string: (p: number, n: number) => {
                    text += JSON.stringify(string(p, n));
                },
                write_string: (p: number, n: number) => {
                    text += string(p, n);
                },
                string_equal: (p: number, n: number, q: number, m: number) =>
                    Number(string(p, n) === string(q, m)),
                format_number: (n: number) => formatted(String(n)),
                format_int: (n: bigint) => formatted(String(n)),
                format_word: (n: bigint) => formatted(String(BigInt.asUintN(64, n))),
                format_char: (n: number) => formatted(String.fromCodePoint(n)),
                quote_string: (p: number, n: number) => formatted(JSON.stringify(string(p, n))),
                remainder: (a: number, b: number) => a % b,
                putchar: (n: number) => {
                    text += String.fromCodePoint(n);
                },
                trap: (code: number) => {
                    trapCode = code;
                },
            },
        });
        memory = instance.exports.memory as WebAssembly.Memory;
        const rng = instance.exports.rng as WebAssembly.Global | undefined;
        if (rng && options.seed !== undefined) rng.value = options.seed >>> 0 || 2463534242;
        const status = (instance.exports.main as (entry?: number) => number | undefined)(
            options.entry,
        );
        if (status !== undefined) return { results: [], output: text, text, instance, status };
    } catch (error) {
        const diagnostic = trapCode === undefined ? undefined : diagnostics[trapCode - 10];
        throw new BackendDiagnostic(
            'wasm-runtime',
            `${String(error)}${trapCode === undefined ? '' : ` (Laminar trap ${trapCode})`}${diagnostic ? `: ${diagnostic.code}: ${diagnostic.message}` : ''}`,
            undefined,
            diagnostic?.source,
        );
    }
    try {
        return { ...parseRun(text), text, instance };
    } catch (error) {
        throw new BackendDiagnostic('wasm-result', `${String(error)}\nOutput: ${text}`);
    }
}
