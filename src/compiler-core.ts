import { emitWasm, type WasmEmitOptions } from './backends/wasm/emit.ts';
import { wasmTarget } from './backend/target.ts';
export type { ResolvedPlatformSelection } from './runtime-services.ts';
import { verifyIR } from './verification.ts';
import { prepareProgram } from './optimized-ir/optimize.ts';
import { expandNativeProgram } from './optimized-ir/expand.ts';
import type { OptimizedProgram, OptimizationOptions } from './optimized-ir/optimized-ir.ts';
import { analyzeProgram } from './modules.ts';
import { lowerCheckedProgram } from './module-check.ts';
export { analyzeProgram, checkProgram, checkProgramTests, MemoryModuleHost } from './modules.ts';
export { generateSchemaArtifact, resolveApplicationSchema } from './schema-js.ts';
export type {
    ApplicationSchemaSource,
    ResolvedApplicationSchema,
    SchemaArtifact,
} from './schema-js.ts';
export { collectSchemaShapes, schemaEncodingVersion, schemaFingerprint } from './schema-shapes.ts';
export type { CheckedSchema, CheckedSchemaShape } from './schema-shapes.ts';
export type { SourceOptions } from './frontend.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { CompileError, programSource, type SourceOptions } from './frontend.ts';
import { splitOptions, type SplitOptions } from './check-options.ts';
import { backendError } from './frontend/unit-check.ts';
import { lowerLinearProgram } from './linear-ir/lower-linear.ts';
import { refuseReleasedArguments } from './typed-ir/place-semantics.ts';
import { verifyLinearProgram } from './linear-ir/verify-linear.ts';
import type { LinearProgram } from './linear-ir/linear-ir.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import type { ConcreteProgram } from './concrete-ir/concrete-ir.ts';
import { compileOptimizedConcreteProgram } from './concrete-ir/lower-concrete.ts';
import { withEmptyNeeds } from './specialize/specialize.ts';
import type { TargetConfig } from './backend/target.ts';
import { emitC } from './backends/c/emit.ts';
import { lowerC } from './backends/c/lower.ts';
import { printC } from './backends/c/syntax.ts';
import type { SemanticType } from './frontend/elaborated.ts';
import { namedCases } from './core/semantic.ts';
import { emitGo } from './backends/go/emit.ts';
import { emitLean } from './backends/lean/emit.ts';
import { textKind, type EmitCache, type EmitKind } from './emit-cache.ts';
import type { CompileSession, OptimizationMemo } from './cache-types.ts';

export { CompileError, checkSource, checkSourceWithItems } from './frontend.ts';
export type { TopLevelItem, ThrownCase } from './frontend.ts';
export {
    throwProvenancePaths,
    throwProvenanceSites,
    throwProvenanceLeaves,
    provenancePathLimit,
} from './throw-provenance.ts';
export type {
    CalleeRef,
    DefinitionId,
    DefinitionProvenance,
    ProvenanceEnd,
    ProvenanceLeaf,
    ProvenancePath,
    ProvenanceStep,
    ThrowCaseProvenance,
    ThrowProvenanceGraph,
    ThrowSite,
    PassedRef,
    LensRef,
} from './throw-provenance.ts';
export { optimizeTypedProgram, prepareProgram } from './optimized-ir/optimize.ts';
export { verifyOptimizedProgram } from './optimized-ir/verify.ts';
export { printOptimizedProgram } from './optimized-ir/print.ts';
export type { OptimizedProgram, OptimizationOptions } from './optimized-ir/optimized-ir.ts';
export type { CompileStage, SourceLocation } from './frontend.ts';

export type CompileOptions = SourceOptions & {
    target: TargetConfig;
    specializeLenses?: readonly string[];
    optimization?: OptimizationOptions;
    /**
     * Root these entry units, in order, and emit a program that runs only the one whose index is
     * its argument. Without this, the last top-level expression is the entry.
     */
    dispatch?: readonly string[];
    /** A test build: print where the last error was raised, after each result (C and Go). */
    recordRaises?: boolean;
    /** Inspect the verified generic boundary before target lowering. */
    onOptimized?: (optimized: OptimizedProgram) => void;
    /**
     * Keep the emitted source or binary by the optimized program and these options, so emitting
     * the same program again skips target lowering and emission (`src/emit-cache.ts`). On a hit
     * nothing is lowered until the result's `concrete()` is called, which then lowers it once and
     * keeps it. A compile that lowered the program anyway (a miss, or no cache at all) returns
     * that program from `concrete()` without lowering again. A caller that inspects the program
     * on the way (`onConcrete`, `onLowered`) is never served from the cache.
     */
    emitCache?: EmitCache;
    /**
     * The memo optimizing and emitting the checked program may use, passed explicitly by a caller
     * that holds one without a session. A `session` supplies its own (`session.optimization`);
     * an explicit memo wins over it.
     */
    optimizationMemo?: OptimizationMemo;
};

/** The optimization memo a compile entry's options name: explicit, or the session's. */
const optimizationMemoOf = (options: {
    optimizationMemo?: OptimizationMemo;
    session?: CompileSession;
}): OptimizationMemo | undefined => options.optimizationMemo ?? options.session?.optimization;

/**
 * The `concrete` of a compile: the program the compile already lowered, if it did (`lowered`
 * reads it, and is undefined when the compile was served from the emit cache), and otherwise
 * lowered on the first call. Either way it is made at most once.
 */
function concreteOnce(
    lowered: () => ConcreteProgram | undefined,
    lower: () => ConcreteProgram,
): () => ConcreteProgram {
    let made: ConcreteProgram | undefined;
    return () => (made ??= lowered() ?? lower());
}

/** A Wasm binary is held as its own bytes, and handed out as a copy a caller may write to. */
const wasmKind: EmitKind<Uint8Array<ArrayBuffer>> = {
    domain: 'wasm',
    contentKeys: true,
    size: (bytes) => bytes.byteLength,
    share: (bytes) => bytes.slice(),
};
export type Compiled = {
    program: TypedProgram;
    optimized: OptimizedProgram;
    /** The concrete program of the emitted code, made by the first call and kept after it. */
    concrete(): ConcreteProgram;
    language: 'c' | 'go' | 'ts';
    code: string;
    /** Empty in strict mode; all deferred source diagnostics are retained, including omitted display errors. */
    diagnostics: readonly import('./diagnostics.ts').Diagnostic[];
};

/**
 * Check, specialize and emit. The entry is the last top-level expression; its result
 * is printed by the generated test adapter. Emission never invokes a compiler, and
 * symbol names depend only on the program and target.
 */
export function compileSource(source: string, options: CompileOptions): Compiled {
    const checked = checkedInput(
        programSource(source, options),
        splitOptions(options, 'compiling'),
    );
    return compileProgram(checked.program, checked.sources, {
        ...options,
        specializeLenses: sourceLensSelectors(checked, options.specializeLenses),
        diagnostics: checked.diagnostics,
    });
}

/** Extract a named definition and its reachable dependencies as a Lean library. */
export function compileLeanSource(
    source: string,
    definition: string,
    options: SourceOptions = {},
): string {
    const root = programSource(source, options);
    const checked = checkedInput(root, splitOptions({ ...options, typeErrors: 'strict' }));
    const id = checked.rootBindings.values.get(definition);
    const unit = checked.program.units.find(
        (candidate) => candidate.definition && candidate.definition === id,
    );
    if (!unit?.definition)
        throw new CompileError(
            'backend',
            'missing-lean-definition',
            `No local definition named ${definition}`,
        );
    try {
        const program = compileLinearDefinition(checked.program, unit.definition);
        const fn = program.functions.find((candidate) => candidate.definition === unit.definition)!;
        return emitLean(program, root.id, fn.name, unit.entry.origin);
    } catch (error) {
        throw backendError(error, checked.sources, checked.program);
    }
}

export type CompiledWasm = Omit<Compiled, 'language' | 'code'> & {
    language: 'wasm';
    bytes: Uint8Array<ArrayBuffer>;
};
/** Browser-safe direct Wasm compilation. No C compiler or external assembler is invoked. */
export function compileWasmSource(
    source: string,
    options: Omit<CompileOptions, 'target'> &
        Omit<WasmEmitOptions, 'dispatch'> & { target?: TargetConfig } = {},
): CompiledWasm {
    const checked = checkedInput(
        programSource(source, options),
        splitOptions(options, 'compiling'),
    );
    return compileWasmProgram(checked.program, checked.sources, {
        ...options,
        specializeLenses: sourceLensSelectors(checked, options.specializeLenses),
        diagnostics: checked.diagnostics,
    });
}

type WasmProgramOptions = Omit<CompileOptions, 'target'> &
    Omit<WasmEmitOptions, 'dispatch'> & {
        target?: TargetConfig;
        /** Inspect the concrete program before binary lowering, which may still reject it. */
        onConcrete?: (concrete: ConcreteProgram) => void;
        /** The diagnostics a deferred check reported, which the result carries. */
        diagnostics?: readonly import('./diagnostics.ts').Diagnostic[];
    };

/** Direct Wasm lowering for an already checked program, including linked applications. */
export function compileWasmProgram(
    program: TypedProgram,
    source: string | SourceRegistry,
    options: WasmProgramOptions = {},
): CompiledWasm {
    try {
        const optimized = prepareProgram(
            program,
            options.optimization,
            optimizationMemoOf(options),
        );
        options.onOptimized?.(optimized);
        return emitOptimizedWasm(program, optimized, options);
    } catch (error) {
        throw backendError(error, source, program);
    }
}

/** The binary of a program that is already optimized (`program` is what it was made from). */
export function emitOptimizedWasm(
    program: TypedProgram,
    optimized: OptimizedProgram,
    options: WasmProgramOptions = {},
): CompiledWasm {
    const last = optimized.body.units.findLast((u) => !u.definition);
    const entries = options.dispatch ?? (last ? [last.id] : []);
    if (!entries.length)
        throw new CompileError('backend', 'missing-entry', 'No top-level expression to run');
    const target = options.target ?? wasmTarget();
    const roots = entries.map((unit) => ({ unit, arguments: [] }));
    const lowering = { specializeLenses: options.specializeLenses };
    const emit = {
        maxMemoryPages: options.maxMemoryPages,
        dispatch: !!options.dispatch,
        exitCode: options.exitCode,
        singleValue: options.singleValue,
        ...(options.poisonReclaimed ? { poisonReclaimed: true } : {}),
    };
    const lower = () => compileOptimizedConcreteProgram(optimized, target, roots, lowering);
    const diagnostics = options.diagnostics ?? [];
    if (options.emitCache && !options.onConcrete && !options.onLowered) {
        let lowered: ConcreteProgram | undefined;
        const bytes = options.emitCache.memo(
            wasmKind,
            optimized,
            { target, roots, lowering, emit },
            () => emitWasm((lowered = lower()), emit),
            optimizationMemoOf(options),
        );
        return {
            program,
            optimized,
            concrete: concreteOnce(() => lowered, lower),
            language: 'wasm',
            bytes,
            diagnostics,
        };
    }
    const concrete = lower();
    options.onConcrete?.(concrete);
    const bytes = emitWasm(concrete, { ...emit, onLowered: options.onLowered });
    return {
        program,
        optimized,
        concrete: concreteOnce(() => concrete, lower),
        language: 'wasm',
        bytes,
        diagnostics,
    };
}

/** Root source spellings resolve before canonical module identities reach specialization. */
function sourceLensSelectors(
    checked: ReturnType<typeof checkedInput>,
    selectors: readonly string[] | undefined,
): readonly string[] | undefined {
    return selectors?.map((name) => {
        const definition = checked.rootBindings.values.get(name);
        const unit = checked.program.units.find((u) => u.definition === definition);
        return (
            unit?.bindings.find((b) => b.kind === 'global' && b.definition === definition)?.name ??
            name
        );
    });
}

/** The same, for a program already checked from `source`. */
export function compileProgram(
    program: TypedProgram,
    source: string | SourceRegistry,
    options: Omit<CompileOptions, 'mode'> & {
        /** The diagnostics a deferred check reported, which the result carries. */
        diagnostics?: readonly import('./diagnostics.ts').Diagnostic[];
    },
): Compiled {
    try {
        if (options.target.abi === 'wasm')
            throw new CompileError(
                'backend',
                'unsupported-target',
                'Use compileWasmSource for binary Wasm output',
            );
        const optimization = optimizationMemoOf(options);
        const optimized = prepareProgram(program, options.optimization, optimization);
        options.onOptimized?.(optimized);
        const last = optimized.body.units.findLast((u) => !u.definition);
        const entries = options.dispatch ?? (last ? [last.id] : []);
        if (!entries.length)
            throw new CompileError('backend', 'missing-entry', 'No top-level expression to run');
        const roots = entries.map((unit) => ({ unit, arguments: [] }));
        const lowering = { specializeLenses: options.specializeLenses };
        const lower = () =>
            compileOptimizedConcreteProgram(optimized, options.target, roots, lowering);
        const emit = {
            dispatch: !!options.dispatch,
            ...(options.recordRaises ? { recordRaises: true } : {}),
        };
        const language = options.target.abi === 'go' ? 'go' : 'c';
        const print = (concrete: ConcreteProgram) =>
            language === 'go' ? emitGo(concrete, emit) : emitC(concrete, emit);
        const diagnostics = options.diagnostics ?? [];
        if (options.emitCache) {
            let lowered: ConcreteProgram | undefined;
            const code = options.emitCache.memo(
                textKind(language),
                optimized,
                { target: options.target, roots, lowering, emit },
                () => print((lowered = lower())),
                optimization,
            );
            return {
                program,
                optimized,
                concrete: concreteOnce(() => lowered, lower),
                language,
                code,
                diagnostics,
            };
        }
        const concrete = lower();
        return {
            program,
            optimized,
            concrete: concreteOnce(() => concrete, lower),
            language,
            code: print(concrete),
            diagnostics,
        };
    } catch (error) {
        throw backendError(error, source, program);
    }
}

/**
 * Check a program and lower it to the verified linear IR. It takes no target: that IR has no
 * ABI or layout. `onInvalid` sees IR that fails verification, which is the IR worth reading.
 */
export function compileLinear(
    source: string,
    options: SourceOptions & {
        optimization?: OptimizationOptions;
        optimizationMemo?: OptimizationMemo;
        onInvalid?: (program: LinearProgram) => void;
    } = {},
): LinearProgram {
    return compileLinearWithDiagnostics(source, options).program;
}

/** The deferred counterpart to `compileLinear`; strict compilation returns an empty diagnostic list. */
export function compileLinearWithDiagnostics(
    source: string,
    options: SourceOptions & {
        optimization?: OptimizationOptions;
        optimizationMemo?: OptimizationMemo;
        onInvalid?: (program: LinearProgram) => void;
    } = {},
): {
    program: LinearProgram;
    diagnostics: readonly import('./diagnostics.ts').Diagnostic[];
} {
    const checked = checkedInput(
        programSource(source, options),
        splitOptions(options, 'compiling'),
    );
    return {
        program: compileLinearProgram(checked.program, checked.sources, {
            ...options,
            optimizationMemo: optimizationMemoOf(options),
        }),
        diagnostics: checked.diagnostics,
    };
}

/** Lower a named root directly from checked IR, preserving structural recursion for Lean. */
function compileLinearDefinition(program: TypedProgram, root: string): LinearProgram {
    refuseReleasedArguments(program, 'Lean');
    // Only a loop has canonical reads this early.
    const linear = lowerLinearProgram(expandNativeProgram(program), root);
    if (verifyIR) verifyLinearProgram(linear, { typed: true });
    return linear;
}

/** Linear lowering for an already checked program, including linked applications. */
export function compileLinearProgram(
    program: TypedProgram,
    source: string | SourceRegistry,
    options: {
        optimization?: OptimizationOptions;
        optimizationMemo?: OptimizationMemo;
        onInvalid?: (program: LinearProgram) => void;
    } = {},
): LinearProgram {
    try {
        const optimized = prepareProgram(program, options.optimization, options.optimizationMemo);
        // Linear lowering still speaks the original vocabulary.
        const linear = lowerLinearProgram(expandNativeProgram(optimized.body));
        try {
            if (verifyIR) verifyLinearProgram(linear);
        } catch (error) {
            options.onInvalid?.(linear);
            throw error;
        }
        return linear;
    } catch (error) {
        throw backendError(error, source, program);
    }
}

/**
 * A top-level definition or member, as in `Point.add`, exported to the host; generic ones
 * need type arguments. A constant is exported as a function of no arguments.
 */
export type HostExport = {
    name: string;
    symbol?: string;
    typeArguments?: SemanticType[];
};
export type CompiledLibrary = {
    program: TypedProgram;
    optimized: OptimizedProgram;
    concrete: ConcreteProgram;
    code: string;
    /** C declarations for the host: exports, handle types and disposal functions. */
    header: string;
    diagnostics: readonly import('./diagnostics.ts').Diagnostic[];
};

/**
 * Compile definitions into a C library with a host ABI and header (see the C
 * backend's host export notes). The library has no `main` and prints nothing.
 */
function holdsLinearClosure(type: SemanticType): boolean {
    switch (type.tag) {
        case 'fn':
            return type.capture === 'linear';
        case 'con':
            return type.args.some(holdsLinearClosure);
        case 'tuple':
            return type.items.some(holdsLinearClosure);
        case 'record':
            return (
                type.fields.some((f) => holdsLinearClosure(f.type)) ||
                (!!type.rest && holdsLinearClosure(type.rest))
            );
        case 'union':
            return holdsLinearClosure(type.row);
        case 'variable':
        case 'needs':
            return false;
    }
}

/**
 * What calling an export, or a function it returns, can throw. Undefined if nothing can:
 * what its parameters throw is the program's to pass on, which the first case covers.
 */
function errorsOf(type: SemanticType): string[] | undefined {
    switch (type.tag) {
        case 'fn': {
            const row = type.throws;
            if (row) return row.tag === 'record' ? namedCases(row.fields).map((f) => f.name) : [];
            return type.result.tag === 'plain' ? errorsOf(type.result.value) : undefined;
        }
        case 'tuple':
            return type.items.map(errorsOf).find((v) => v !== undefined);
        case 'record':
            return type.fields.map((f) => errorsOf(f.type)).find((v) => v !== undefined);
        default:
            return undefined;
    }
}

export function compileLibrary(
    source: string,
    options: SourceOptions & {
        target: TargetConfig;
        exports: readonly HostExport[];
        specializeLenses?: readonly string[];
        optimization?: OptimizationOptions;
        optimizationMemo?: OptimizationMemo;
    },
): CompiledLibrary {
    const checked = checkedInput(
        programSource(source, options),
        splitOptions(options, 'compiling'),
    );
    const program = checked.program;
    if (options.target.abi !== 'c11')
        throw new CompileError('backend', 'unsupported-export', 'Host exports use the C ABI');
    if (!options.exports.length)
        throw new CompileError('backend', 'missing-export', 'No definitions to export');
    const roots = options.exports.map((e) => {
        const definition = checked.rootBindings.values.get(e.name);
        // A definition whose errors left it no signature has no ABI to export.
        const unit =
            definition === undefined
                ? undefined
                : program.units.find((u) => u.definition === definition);
        if (!unit)
            throw new CompileError(
                'backend',
                'unknown-export',
                checked.diagnostics.length
                    ? `No top-level definition ${e.name} with a valid signature`
                    : `No top-level definition ${e.name}`,
            );
        const type = unit.signature.type;
        if (type.tag !== 'fn')
            throw new CompileError('backend', 'unsupported-export', `${e.name} is not a function`);
        if (type.result.tag === 'plain' && holdsLinearClosure(type.result.value))
            throw new CompileError(
                'backend',
                'unsupported-export',
                `${e.name} returns a closure that must be called, which a host could drop instead`,
            );
        const thrown = errorsOf(type);
        if (thrown)
            throw new CompileError(
                'backend',
                'unsupported-export',
                `${e.name} can throw ${thrown.join(', ') || 'errors'}${
                    type.throws ? '' : ', through a function it returns'
                }, which a host cannot catch yet`,
            );
        if (type.needs?.tag === 'needs')
            throw new CompileError(
                'backend',
                'unsupported-export',
                `${e.name} needs ${type.needs.entries
                    .map((n) => n.name)
                    .join(', ')}, which a host cannot supply yet`,
            );
        const args = withEmptyNeeds(unit.signature, e.typeArguments ?? []);
        if (args.length !== unit.signature.quantified.length)
            throw new CompileError(
                'backend',
                'unsupported-export',
                `Export ${e.name} needs ${unit.signature.quantified.length} type argument(s)`,
            );
        return {
            unit: unit.id,
            arguments: args,
            parameters: type.args.map((a) =>
                a.tag === 'plain'
                    ? ({ kind: 'data' } as const)
                    : ({ kind: 'lens', topology: { kind: 'thin' } } as const),
            ),
        };
    });
    try {
        const optimized = prepareProgram(
            program,
            options.optimization,
            optimizationMemoOf(options),
        );
        const concrete = compileOptimizedConcreteProgram(optimized, options.target, roots, {
            specializeLenses: sourceLensSelectors(checked, options.specializeLenses),
        });
        const unit = lowerC(concrete, {
            exports: options.exports.map((e, entry) => ({
                // A member's dot is no part of a C name. Two exports that this gives one
                // symbol are refused, and either can be given a `symbol` of its own.
                symbol: e.symbol ?? `laminar_${e.name.replace(/[^A-Za-z0-9_]/g, '_')}`,
                entry,
            })),
        });
        const header = [
            '#ifndef LAMINAR_H',
            '#define LAMINAR_H',
            ...unit.header!,
            '#endif',
            '',
        ].join('\n');
        return {
            program,
            optimized,
            concrete,
            code: printC(unit),
            header,
            diagnostics: checked.diagnostics,
        };
    } catch (error) {
        throw backendError(error, checked.sources, program);
    }
}

/** A single file is the one-unit graph, so its identities and ABI names are the graph's. */
function checkedInput(root: SourceUnit, split: SplitOptions) {
    const checked = analyzeProgram(root, split);
    return {
        program: lowerCheckedProgram(checked),
        sources: checked.graph.sources,
        rootBindings: checked.rootBindings,
        diagnostics: checked.diagnostics,
    };
}
