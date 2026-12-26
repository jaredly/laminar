import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { structuralEqual } from '@/src/structural-equal.ts';
import { lowerWasm } from './lower.ts';
import type { WasmOptions } from './lower/module.ts';
import { encodeWasm } from './encode.ts';
import { printWasm } from './print.ts';
import { runWasm } from './run.ts';
import type { WasmModule } from './syntax.ts';
export { runWasm };
/** No temporary files on success. Failure artifacts retain both binary and readable WAT. */
export async function buildAndRunWasm(
    program: ConcreteProgram | Uint8Array<ArrayBuffer>,
    options: WasmOptions & {
        expected?: readonly unknown[];
        output?: string;
        entry?: number;
        seed?: number;
    } = {},
): Promise<unknown[]> {
    let module: WasmModule | undefined, bytes: Uint8Array<ArrayBuffer> | undefined;
    let stage = 'wasm-encode';
    try {
        if (program instanceof Uint8Array) bytes = program;
        else {
            module = lowerWasm(program, options);
            bytes = encodeWasm(module);
        }
        const result = runWasm(bytes, options);
        stage = 'wasm-result';
        if (options.expected && !structuralEqual(result.results, options.expected))
            throw Error(
                `Expected ${JSON.stringify(options.expected)}, got ${JSON.stringify(result.results)}`,
            );
        if (options.output !== undefined && result.output !== options.output)
            throw Error(
                `Expected output ${JSON.stringify(options.output)}, got ${JSON.stringify(result.output)}`,
            );
        return result.results;
    } catch (error) {
        if (error instanceof BackendDiagnostic) stage = error.code;
        const directory = await mkdtemp(join(tmpdir(), 'laminar-wasm-'));
        const artifacts: Promise<unknown>[] = [
            writeFile(
                join(directory, 'build.json'),
                JSON.stringify(
                    { stage, error: String(error), options, engine: process.version },
                    null,
                    2,
                ),
            ),
        ];
        if (bytes) artifacts.push(writeFile(join(directory, 'module.wasm'), bytes));
        if (module) artifacts.push(writeFile(join(directory, 'module.wat'), printWasm(module)));
        await Promise.all(artifacts);
        throw new BackendDiagnostic(stage, `${String(error)}\nArtifacts: ${directory}`);
    }
}
