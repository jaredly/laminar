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
import { unknownIntsError } from './frontend/policy.ts';
import { lowerTypedProgram } from './typed-ir/lower-typed.ts';
import { SourceRegistry } from './sources.ts';
import {
    CompileError,
    backendError,
    checkSource,
    resolvePolicy,
    programSource,
    analyzeUnit,
    withPlatform,
    type SourceOptions,
} from './frontend.ts';
import { lowerLinearProgram } from './linear-ir/lower-linear.ts';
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
import { emitGo } from './backends/go/emit.ts';
import { declaredInts, type Mode } from './frontend/mode.ts';
import { emitTs } from './backends/ts/emit.ts';
import { textKind, type EmitCache, type EmitKind } from './emit-cache.ts';
import { lowerTs } from './backends/ts/lower.ts';

export { CompileError, checkSource, checkSourceWithItems, resolvePolicy } from './frontend.ts';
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
    mode?: Mode;
    /**
     * Root these entry units, in order, and emit a program that runs only the one whose index is
     * its argument. Without this, the last top-level expression is the entry.
     */
    dispatch?: readonly string[];
    /** Inspect the verified generic boundary before target lowering. */
    onOptimized?: (optimized: OptimizedProgram) => void;
    /**
     * Keep the emitted source or binary by the optimized program and these options, so emitting
     * the same program again skips target lowering and emission (`src/emit-cache.ts`). The
     * `concrete` program of the result is then made only if it is read. A caller that inspects
     * the program on the way (`onConcrete`, `onLowered`) is never served from it.
     */
    emitCache?: EmitCache;
};

/** `result` with `concrete` made when first read, and then kept. */
function lazyConcrete<T extends object>(
    result: Omit<T, 'concrete'>,
    concrete: () => ConcreteProgram,
): T {
    let made: ConcreteProgram | undefined;
    return Object.defineProperty(result, 'concrete', {
        enumerable: true,
        get: () => (made ??= concrete()),
    }) as T;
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
    concrete: ConcreteProgram;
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
    const checked = checkedInput(source, options);
    return {
        ...compileProgram(checked.program, checked.sources, {
            ...options,
            specializeLenses: sourceLensSelectors(checked, options.specializeLenses),
        }),
        diagnostics: checked.diagnostics,
    };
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
    const checked = checkedInput(source, options);
    return {
        ...compileWasmProgram(checked.program, checked.sources, {
            ...options,
            specializeLenses: sourceLensSelectors(checked, options.specializeLenses),
        }),
        diagnostics: checked.diagnostics,
    };
}

type WasmProgramOptions = Omit<CompileOptions, 'target'> &
    Omit<WasmEmitOptions, 'dispatch'> & {
        target?: TargetConfig;
        /** Inspect the concrete program before binary lowering, which may still reject it. */
        onConcrete?: (concrete: ConcreteProgram) => void;
    };

/** Direct Wasm lowering for an already checked program, including linked applications. */
export function compileWasmProgram(
    program: TypedProgram,
    source: string | SourceRegistry,
    options: WasmProgramOptions = {},
): CompiledWasm {
    try {
        const optimized = prepareProgram(program, options.optimization);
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
    };
    const lower = () => compileOptimizedConcreteProgram(optimized, target, roots, lowering);
    if (options.emitCache && !options.onConcrete && !options.onLowered) {
        let lowered: ConcreteProgram | undefined;
        const bytes = options.emitCache.memo(
            wasmKind,
            optimized,
            { target, roots, lowering, emit },
            () => emitWasm((lowered = lower()), emit),
        );
        return lazyConcrete<CompiledWasm>(
            { program, optimized, language: 'wasm', bytes, diagnostics: [] },
            () => lowered ?? lower(),
        );
    }
    const concrete = lower();
    options.onConcrete?.(concrete);
    const bytes = emitWasm(concrete, { ...emit, onLowered: options.onLowered });
    return { program, optimized, concrete, language: 'wasm', bytes, diagnostics: [] };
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
    options: Omit<CompileOptions, 'mode'>,
): Compiled {
    try {
        if (options.target.abi === 'wasm')
            throw new CompileError(
                'backend',
                'unsupported-target',
                'Use compileWasmSource for binary Wasm output',
            );
        const optimized = prepareProgram(program, options.optimization);
        options.onOptimized?.(optimized);
        const last = optimized.body.units.findLast((u) => !u.definition);
        const entries = options.dispatch ?? (last ? [last.id] : []);
        if (!entries.length)
            throw new CompileError('backend', 'missing-entry', 'No top-level expression to run');
        const roots = entries.map((unit) => ({ unit, arguments: [] }));
        const lowering = { specializeLenses: options.specializeLenses };
        const lower = () =>
            compileOptimizedConcreteProgram(optimized, options.target, roots, lowering);
        const emit = { dispatch: !!options.dispatch };
        const language = options.target.abi === 'go' ? 'go' : 'c';
        const print = (concrete: ConcreteProgram) =>
            language === 'go' ? emitGo(concrete, emit) : emitC(concrete, emit);
        if (options.emitCache) {
            let lowered: ConcreteProgram | undefined;
            const code = options.emitCache.memo(
                textKind(language),
                optimized,
                { target: options.target, roots, lowering, emit },
                () => print((lowered = lower())),
            );
            return lazyConcrete<Compiled>(
                { program, optimized, language, code, diagnostics: [] },
                () => lowered ?? lower(),
            );
        }
        const concrete = lower();
        return { program, optimized, concrete, language, code: print(concrete), diagnostics: [] };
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
        onInvalid?: (program: LinearProgram) => void;
    } = {},
): { program: LinearProgram; diagnostics: readonly import('./diagnostics.ts').Diagnostic[] } {
    const mode = resolvePolicy(source, options.mode).mode;
    requireLinearMode(mode);
    const checked = checkedInput(source, options);
    return {
        program: compileLinearProgram(checked.program, checked.sources, { ...options, mode }),
        diagnostics: checked.diagnostics,
    };
}

function requireLinearMode(mode?: Mode): void {
    // Shared values would break the single-use rule.
    if (mode === 'dual')
        throw new CompileError(
            'backend',
            'unsupported-linear',
            'The linear backend does not support dual mode',
        );
}

/** Linear lowering for an already checked program, including linked applications. */
export function compileLinearProgram(
    program: TypedProgram,
    source: string | SourceRegistry,
    options: {
        mode?: Mode;
        optimization?: OptimizationOptions;
        onInvalid?: (program: LinearProgram) => void;
    } = {},
): LinearProgram {
    requireLinearMode(options.mode);
    try {
        const optimized = prepareProgram(program, options.optimization);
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
export type HostExport = { name: string; symbol?: string; typeArguments?: SemanticType[] };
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
            if (row) return row.tag === 'record' ? row.fields.map((f) => f.name) : [];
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
        mode?: Mode;
    },
): CompiledLibrary {
    const checked = checkedInput(source, options);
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
                `${e.name} can throw ${thrown.join(', ') || 'errors'}${type.throws ? '' : ', through a function it returns'}, which a host cannot catch yet`,
            );
        if (type.needs?.tag === 'needs')
            throw new CompileError(
                'backend',
                'unsupported-export',
                `${e.name} needs ${type.needs.entries.map((n) => n.name).join(', ')}, which a host cannot supply yet`,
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
        const optimized = prepareProgram(program, options.optimization);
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

/** Preserve legacy source identities and ABI names unless an explicit program context is supplied. */
function checkedInput(source: string, options: SourceOptions) {
    const resolved = withPlatform(options, 'compiling');
    if (resolved.source || resolved.host || resolved.sourceRoot || resolved.ints) {
        const checked = analyzeProgram(programSource(source, resolved), resolved);
        return {
            program: lowerCheckedProgram(checked),
            sources: checked.graph.sources,
            rootBindings: checked.rootBindings,
            diagnostics: checked.diagnostics,
        };
    }
    const root = programSource(source, resolved);
    const sources = new SourceRegistry([root]);
    let checked: ReturnType<typeof analyzeUnit>;
    try {
        checked = analyzeUnit(root, {
            sources,
            policy: resolvePolicy(source, resolved.mode),
            unitId: 'unit',
            typeErrors: resolved.typeErrors,
            serviceBindings: resolved.serviceBindings,
            platformSelection: resolved.platformSelection,
            effectAliases: resolved.effectAliases,
            platformSelected: resolved.platformSelected,
        });
    } catch (error) {
        if (error instanceof CompileError && error.sources)
            throw CompileError.of(source, error.diagnostics);
        throw error;
    }
    if (checked.diagnostics.length)
        resolved.onTypeErrors?.(CompileError.inSources(sources, checked.diagnostics));
    const ints = declaredInts(source);
    if (typeof ints === 'object') throw unknownIntsError(source, ints.invalid);
    try {
        const program = lowerTypedProgram(
            checked.executable,
            checked.imports,
            checked.nominalTypes,
            checked.runtimeAuthority,
        );
        return {
            program: ints ? { ...program, ints } : program,
            sources: source,
            rootBindings: {
                values: new Map(
                    [...checked.interface.values].map(([name, value]) => [name, value.definition]),
                ),
            },
            diagnostics: checked.diagnostics,
        };
    } catch (e) {
        throw backendError(e, source);
    }
}
