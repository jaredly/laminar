import { compileSource } from '../backend/checked-source.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { samples } from '../backend/execution-samples.ts';
import { batchOf } from '../backend/batches.ts';

/** Functions defined in the output, i.e. `T name(...) {` at the start of a line. */
export const defined = (code: string) =>
    new Set(
        [...code.matchAll(/^[A-Za-z_][^\n;{=]*?\b([A-Za-z_]\w*)\([^\n]*\) \{$/gm)].map(
            (m) => m[1]!,
        ),
    );
/** Runtime and generated-helper functions the output calls or points to. */
export const mentioned = (code: string) =>
    new Set(
        [
            ...code.matchAll(
                /\b((?:string|builder|print|drop|dup|vector|char_list|round|host)_\w+|allocate_context|release_context)\b(?=\()/g,
            ),
        ].map((m) => m[1]!),
    );

export function checkReachability(batch: number) {
    for (const sample of batchOf(samples, batch)) {
        let code: string;
        try {
            code = compileSource(sample.source, { target: wasm32Emscripten('test') }).code;
        } catch {
            continue; // not every sample targets C
        }
        const have = defined(code);
        for (const name of mentioned(code))
            if (!have.has(name)) throw Error(`${sample.name}: ${name} is called but not defined`);
    }
}
