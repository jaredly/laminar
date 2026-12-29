/**
 * Runs one Direct Wasm cell in a process of its own, so a cell that never ends can be stopped:
 * the module arrives on stdin, the program's output goes to stdout, and then one record with the
 * value (after U+001E) or the trap (after U+001F).
 */
import { readFileSync, writeSync } from 'node:fs';
import { BackendDiagnostic } from '../../src/backend/target.ts';
import { runWasmValue } from '../../src/backends/wasm/run.ts';
import { printCellValue } from './compiled-result.ts';

const write = (text: string): void => {
    const bytes = Buffer.from(text);
    for (let offset = 0; offset < bytes.length;)
        offset += writeSync(1, bytes, offset, bytes.length - offset);
};

try {
    const { value } = runWasmValue(new Uint8Array(readFileSync(0)), {
        stdin: () => {
            throw new Error(
                'Direct Wasm cannot read input yet. Choose Reference to run this cell.',
            );
        },
        stdout: write,
    });
    write(`\x1e${printCellValue(value)}`);
} catch (error) {
    const trap =
        error instanceof BackendDiagnostic
            ? { code: error.code, message: error.message, source: error.source, node: error.node }
            : { code: 'runtime-fault', message: String((error as Error)?.message ?? error) };
    write(`\x1f${JSON.stringify(trap)}`);
}
