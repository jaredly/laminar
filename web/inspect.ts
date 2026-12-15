import { printOptimizedProgram } from '../src/optimized-ir/print.ts';
import {
    compileProgram,
    compileLinearProgram,
    resolvePolicy,
    CompileError,
    type TopLevelItem,
    type ThrowProvenanceGraph,
} from '../src/compiler-core.ts';
import { backends, type Backend } from './backends.ts';
import { checkPlaygroundSource, platformOnlyMessage } from './platform.ts';
import { printTypedProgram } from '../src/typed-ir/print-typed.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { lowerTs } from '../src/backends/ts/lower.ts';
import { printWasm } from '../src/backends/wasm/print.ts';
import { compileWebWasm } from './wasm-program.ts';
// @ts-ignore
import prettier from 'prettier/standalone';
// @ts-ignore
import babel from 'prettier/parser-babel';

export type Inspection = {
    typed: string;
    optimized: string;
    linear: string;
    linearError?: string;
    concrete: string;
    code: string;
    error?: string;
    /** Each top-level item's inferred type and source position. */
    items: TopLevelItem[];
    /** Calls and `throw`s that explain each definition's thrown cases. */
    throwProvenance: ThrowProvenanceGraph;
    /** The same for each definition's effects. */
    effectProvenance: ThrowProvenanceGraph;
};
export type InspectRequest = { id: number; source: string; backend: Backend };
export type InspectResponse = Inspection & { id: number };

/** Keep checked IR available even when a backend cannot lower the program. */
export function inspectSource(
    source: string,
    backend: Backend,
    defaultPlatform = true,
): Inspection {
    const result: Inspection = {
        typed: '',
        optimized: '',
        linear: '',
        concrete: '',
        code: '',
        items: [],
        throwProvenance: { definitions: [] },
        effectProvenance: { definitions: [] },
    };
    try {
        // Deferred errors are still errors here: they are shown beside what compiled anyway.
        const checked = checkPlaygroundSource(
            source,
            {
                typeErrors: 'defer',
                onTypeErrors: (errors) => {
                    result.error = errors.render();
                },
            },
            defaultPlatform,
        );
        const { program } = checked;
        result.items = checked.items;
        result.throwProvenance = checked.throwProvenance;
        result.effectProvenance = checked.effectProvenance;
        result.typed = printTypedProgram(program);
        if (resolvePolicy(source).mode === 'pure') {
            try {
                result.linear = printLinearProgram(
                    compileLinearProgram(program, checked.sources, {
                        onInvalid: (linear) => {
                            result.linear = printLinearProgram(linear);
                        },
                    }),
                );
            } catch (error) {
                result.linearError = error instanceof CompileError ? error.render() : String(error);
            }
        }
        if (backend === 'reference') {
            // The reference interpreter evaluates the checked program directly: there is no
            // lowering and no generated code, so the checked views above are all it has.
            return result;
        }
        if (backend === 'ts') {
            const lowered = lowerTs(program, {
                ...(checked.hosted && { hostOperations: checked.hosted.hostOperations }),
            });
            result.optimized = printOptimizedProgram(lowered.optimized);
            result.code = refmt(lowered.code);
            return result;
        }
        if (backend === 'wasm') {
            // The direct path has its own entry convention and its own text view, so it never
            // goes through the text-only `compileProgram`. Earlier views stay on a failure.
            compileWebWasm(checked, checked.platform ? 'status' : 'value', {
                onOptimized: (optimized) => {
                    result.optimized = printOptimizedProgram(optimized);
                },
                onConcrete: (concrete) => {
                    result.concrete = printConcreteProgram(concrete);
                },
                // Print now: this is the tree that is encoded next, and nothing else needs it.
                onLowered: (module) => {
                    result.code = printWasm(module);
                },
            });
            return result;
        }
        let compiled;
        try {
            compiled = compileProgram(program, checked.sources, {
                target: backends[backend].target,
                onOptimized: (optimized) => {
                    result.optimized = printOptimizedProgram(optimized);
                },
            });
        } catch (error) {
            // A platform's hosted operations are bound by its adapter, which the playground
            // does not assemble for native targets.
            if (
                checked.hosted &&
                error instanceof CompileError &&
                error.code === 'unknown-import'
            ) {
                result.code = `// ${backends[backend].label} output for an application with a platform needs that\n// platform's adapter to bind its hosted operations. The playground assembles none;\n// choose the Typescript backend to see this program's generated code.\n`;
                return result;
            }
            throw error;
        }
        result.concrete = printConcreteProgram(compiled.concrete);
        result.code = compiled.code;
    } catch (error) {
        // A platform program needs a host the playground does not run; say so instead of
        // repeating the compiler's module-host diagnostic.
        const platform = platformOnlyMessage(source);
        if (platform) {
            result.error = platform;
            return result;
        }
        const message = error instanceof CompileError ? error.render() : String(error);
        result.error = result.error ? `${result.error}\n\n${message}` : message;
    }
    return result;
}

const refmt = (code: string) =>
    prettier.format(code, {
        parser: 'babel-ts',
        plugins: [babel],
    });
