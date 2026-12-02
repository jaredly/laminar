import { executeTypedProgram, type ReferenceValue } from '../../src/eval-typed.ts';
import { BackendDiagnostic } from '../../src/backend/target.ts';
import type { TypedProgram } from '../../src/typed-ir/typed-ir.ts';

/** Semantic observations, not an instruction trace: rewrites may change step counts. */
export function observe(program: TypedProgram, options: { maxSteps?: number } = {}) {
    const effects: unknown[] = [];
    let outcome:
        | { result: ReferenceValue }
        | { error: { name: string; message: string; code?: string; origin?: string } };
    try {
        outcome = {
            result: executeTypedProgram(program, {
                seed: 7,
                maxSteps: options.maxSteps ?? 100_000,
                stdout: (text) => effects.push(['stdout', text]),
                stdin: () => {
                    effects.push(['stdin']);
                    return 'input';
                },
                key: (milliseconds) => {
                    effects.push(['key', milliseconds]);
                    return 'k';
                },
                writeFileSync: (name, contents) => effects.push(['write', name, [...contents]]),
                readFileSync: (name) => {
                    effects.push(['read', name]);
                    return Uint8Array.of(65);
                },
                onRaise: (origin) => effects.push(['raise', origin]),
                onDisposeClosure: () => effects.push(['dispose-closure']),
            }),
        };
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        outcome = {
            error: {
                name: error.name,
                message: error.message,
                ...(error instanceof BackendDiagnostic
                    ? { code: error.code, origin: error.node }
                    : {}),
            },
        };
    }
    return { outcome, effects };
}

/** Keep both graphs available for verification/printing after execution. The caller
 * supplies the transformation; Stage 0 deliberately uses an independent no-op clone. */
export function differential(
    original: TypedProgram,
    transform: (input: TypedProgram) => TypedProgram,
    options: { maxSteps?: number } = {},
) {
    const transformed = transform(original);
    return {
        original,
        transformed,
        before: observe(original, options),
        after: observe(transformed, options),
    };
}
