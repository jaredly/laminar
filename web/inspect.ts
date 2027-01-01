import { locate } from '../src/diagnostics.ts';
import { playgroundMainPath } from '../src/project-files.ts';
import { remapCompileError } from '../src/source-origin.ts';
import type { ProjectOverlay } from '../src/project-files.ts';
import { printOptimizedProgram } from '../src/optimized-ir/print.ts';
import {
    compileProgram,
    compileLinearProgram,
    CompileError,
    type TopLevelItem,
    type ThrowProvenanceGraph,
} from '../src/compiler-core.ts';
import { documentHighlights, type Highlight } from '../src/language-service/highlights.ts';
import { backends, type Backend } from './backends.ts';
import { checkPlaygroundSource, missingImportMessage, playgroundSession } from './platform.ts';
import { emitPlatformSource } from './platform-emit.ts';
import { printTypedProgram } from '../src/typed-ir/print-typed.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { lowerTs } from '../src/backends/ts/lower.ts';
import { printWasm } from '../src/backends/wasm/print.ts';
import { compileWebWasm } from './wasm-program.ts';
import { hasPlatformWasmAdapter, inspectPlatformWasm } from './platform-wasm.ts';
// @ts-ignore
import prettier from 'prettier/standalone';
// @ts-ignore
import babel from 'prettier/parser-babel';

export type InspectionLocation = {
    path: string;
    offset: number;
    line: number;
    column: number;
};

export type Inspection = {
    typed: string;
    optimized: string;
    linear: string;
    linearError?: string;
    concrete: string;
    code: string;
    error?: string;
    diagnosticLocations?: InspectionLocation[];
    /** Each top-level item's inferred type and source position. */
    items: TopLevelItem[];
    /** Calls and `throw`s that explain each definition's thrown cases. */
    throwProvenance: ThrowProvenanceGraph;
    /** The same for each definition's effects. */
    effectProvenance: ThrowProvenanceGraph;
    /**
     * What the checker knows about each variable and function name in the document, in order.
     * Absent when the check failed outright, as on a syntax error.
     */
    highlights?: Highlight[];
};
export type InspectRequest = {
    id: number;
    source: string;
    backend: Backend;
    /** The document's authored virtual path; omitted for custom source (`/playground/main.lm`). */
    path?: string;
    pure?: boolean;
};
export type InspectResponse = Inspection & { id: number };

/** Keep checked IR available even when a backend cannot lower the program. */
export function inspectSource(
    source: string,
    backend: Backend,
    defaultPlatform = true,
    path?: string,
    {
        pure = false,
        overlay,
        check = checkPlaygroundSource,
    }: { pure?: boolean; overlay?: ProjectOverlay; check?: typeof checkPlaygroundSource } = {},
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
    const report = (error: CompileError): string => {
        const authored = remapCompileError(error);
        const sources = new Map(authored.sources?.list().map((unit) => [unit.id, unit]));
        const locations = (result.diagnosticLocations ??= []);
        for (const { primary } of authored.diagnostics) {
            if (!primary) continue;
            const unit = primary.sourceId === undefined ? undefined : sources.get(primary.sourceId);
            if (primary.sourceId !== undefined && !unit) continue;
            const offset = primary.span.start;
            const text = unit?.text ?? source;
            if (offset < 0 || offset > text.length) continue;
            const path = unit?.path ?? authoredPath;
            if (locations.some((one) => one.path === path && one.offset === offset)) continue;
            const { line, column } = locate(text, offset);
            locations.push({ path, offset, line, column });
        }
        return authored.render();
    };
    const authoredPath = path ?? playgroundMainPath;
    try {
        // Deferred errors are still errors here: they are shown beside what compiled anyway.
        const checked = check(
            source,
            {
                pure,
                typeErrors: 'defer',
                onTypeErrors: (errors) => {
                    result.error = report(errors);
                },
                path,
                overlay,
            },
            defaultPlatform,
        );
        const { program } = checked;
        // Before any lowering, so that a backend failure does not lose them.
        result.highlights = documentHighlights(checked.index.graph, checked.index.unit, { pure });
        result.items = checked.items;
        result.throwProvenance = checked.throwProvenance;
        result.effectProvenance = checked.effectProvenance;
        result.typed = printTypedProgram(program);
        if (pure) {
            try {
                result.linear = printLinearProgram(
                    compileLinearProgram(program, checked.sources, {
                        optimizationMemo: playgroundSession.optimization,
                        onInvalid: (linear) => {
                            result.linear = printLinearProgram(linear);
                        },
                    }),
                );
            } catch (error) {
                result.linearError = error instanceof CompileError ? report(error) : String(error);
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
                emitCache: playgroundSession.emit,
                optimizationMemo: playgroundSession.optimization,
            });
            result.optimized = printOptimizedProgram(lowered.optimized);
            result.code = refmt(lowered.code);
            return result;
        }
        if (backend === 'wasm') {
            // A platform with the browser direct Wasm adapter emits its boundary program. Other
            // hosted platforms still have no adapter and keep the refusal below.
            if (checked.hosted && hasPlatformWasmAdapter(source, path)) {
                const inspected = inspectPlatformWasm(source, {
                    path,
                    overlay,
                    typeErrors: 'defer',
                    onTypeErrors: (errors) => {
                        result.error = report(errors);
                    },
                });
                result.optimized = printOptimizedProgram(inspected.optimized);
                result.concrete = printConcreteProgram(inspected.concrete);
                result.code = inspected.wat;
                return result;
            }
            // The direct path has its own entry convention and its own text view, so it never
            // goes through the text-only `compileProgram`. Earlier views stay on a failure.
            compileWebWasm(checked, checked.platform ? 'status' : 'value', {
                optimizationMemo: playgroundSession.optimization,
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
        if (checked.hosted) {
            // The adapter binds a platform's hosted operations, so the program is prepared for
            // this backend's boundary profile and emitted with its bindings. Text only.
            const emitted = emitPlatformSource(source, backend, {
                path,
                overlay,
                typeErrors: 'defer',
                onTypeErrors: (errors) => {
                    result.error = report(errors);
                },
            });
            result.optimized = printOptimizedProgram(emitted.optimized);
            result.concrete = printConcreteProgram(emitted.concrete);
            result.code = emitted.code;
            return result;
        }
        const compiled = compileProgram(program, checked.sources, {
            target: backends[backend].target,
            optimizationMemo: playgroundSession.optimization,
            onOptimized: (optimized) => {
                result.optimized = printOptimizedProgram(optimized);
            },
        });
        result.concrete = printConcreteProgram(compiled.concrete());
        result.code = compiled.code;
    } catch (error) {
        // A missing module or platform is not in the playground's tree; say so instead of
        // repeating the compiler's module-host diagnostic.
        const missing =
            error instanceof CompileError &&
            (error.code === 'platform/header-context' ||
                error.code === 'import-loader-required' ||
                (Object.keys(overlay ?? {}).length === 0 &&
                    error.code === 'import-not-found' &&
                    error.diagnostics[0]?.primary?.sourceId === authoredPath)) &&
            missingImportMessage(source, path);
        if (missing) {
            result.error = missing;
            return result;
        }
        const message = error instanceof CompileError ? report(error) : String(error);
        result.error = result.error ? `${result.error}\n\n${message}` : message;
    }
    return result;
}

const refmt = (code: string) =>
    prettier.format(code, {
        parser: 'babel-ts',
        plugins: [babel],
    });
