import { checkSource, compileProgram, CompileError } from '../src/compiler-core.ts';
import { backends, type Backend } from './backends.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';

export type Inspection = { typed: string; concrete: string; code: string; error?: string };
export type InspectRequest = { id: number; source: string; backend: Backend };
export type InspectResponse = Inspection & { id: number };

/** Keep checked IR available even when a backend cannot lower the program. */
export function inspectSource(source: string, backend: Backend): Inspection {
    const result: Inspection = { typed: '', concrete: '', code: '' };
    try {
        const program = checkSource(source, { mode: 'dual' });
        result.typed = JSON.stringify(program, null, 2);
        const compiled = compileProgram(program, source, { target: backends[backend].target });
        result.concrete = printConcreteProgram(compiled.concrete);
        result.code = compiled.code;
    } catch (error) {
        result.error = error instanceof CompileError ? error.render() : String(error);
    }
    return result;
}
