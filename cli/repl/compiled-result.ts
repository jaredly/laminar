/**
 * The value a cell run in another process reports, as `formatReplValue` reads it. C and Go
 * programs print one line of JSON (`src/backend/protocol.ts`), and the Wasm cell process prints
 * the same shapes, so a whole number past 2^53 must be read exactly, not by `JSON.parse`.
 */
import type { WasmValue } from '../../src/backends/wasm/run.ts';

/** A string token, kept as it is, or a number token. */
const token = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

const revive = (value: unknown): WasmValue => {
    if (Array.isArray(value)) return value.map(revive);
    if (!value || typeof value !== 'object') return value as WasmValue;
    const object = value as Record<string, unknown>;
    if (typeof object.$int === 'string') return BigInt(object.$int);
    // Non-finite numbers and negative zero are spelled as objects.
    if (typeof object.number === 'string') return Number(object.number);
    if (object.kind === 'variant')
        return {
            kind: 'variant',
            name: object.name as string,
            items: (object.items as unknown[]).map(revive),
        };
    return { kind: 'function' };
};

export function parseCellValue(json: string): WasmValue {
    const exact = json.replace(token, (part) =>
        part.startsWith('"') || /[.eE]/.test(part) || Number.isSafeInteger(Number(part))
            ? part
            : `{"$int":"${part}"}`,
    );
    return revive(JSON.parse(exact));
}

/** The same shapes as JSON, for the process that has the value. */
export const printCellValue = (value: WasmValue): string =>
    JSON.stringify(value, (_key, part) =>
        typeof part === 'bigint'
            ? { $int: String(part) }
            : typeof part === 'number' && (!Number.isFinite(part) || Object.is(part, -0))
              ? { number: Object.is(part, -0) ? '-0' : String(part) }
              : part,
    );

/** Splits what a cell process wrote into the program's own output and the record after `mark`. */
export function splitRecord(stdout: string, mark: string): { output: string; record?: string } {
    const at = stdout.lastIndexOf(mark);
    return at < 0
        ? { output: stdout }
        : { output: stdout.slice(0, at), record: stdout.slice(at + mark.length) };
}
