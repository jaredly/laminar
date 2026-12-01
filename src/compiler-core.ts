// import { CompileError, backendError, checkSource } from './frontend.ts';
// import type { TypedProgram } from './typed-ir/typed-ir.ts';
// import type { ConcreteProgram } from './concrete-ir/concrete-ir.ts';
// import { compileConcreteProgram } from './concrete-ir/lower-concrete.ts';
// import { withEmptyNeeds } from './specialize/specialize.ts';
// import type { TargetConfig } from './backend/target.ts';
// import { emitC } from './backends/c/emit.ts';
// import { lowerC } from './backends/c/lower.ts';
// import { printC } from './backends/c/syntax.ts';
// import type { SemanticType } from './frontend/elaborated.ts';
// import { emitGo } from './backends/go/emit.ts';
// import type { Mode } from './frontend/mode.ts';
//
// export { CompileError, checkSource, resolvePolicy } from './frontend.ts';
// export type { CompileStage, SourceLocation } from './frontend.ts';
//
// export type CompileOptions = {
//     target: TargetConfig;
//     specializeLenses?: readonly string[];
//     mode?: Mode;
// };
// export type Compiled = {
//     program: TypedProgram;
//     concrete: ConcreteProgram;
//     language: 'c' | 'go';
//     code: string;
// };
//
// /**
//  * Check, specialize and emit. The entry is the last top-level expression; its result
//  * is printed by the generated test adapter. Emission never invokes a compiler, and
//  * symbol names depend only on the program and target.
//  */
// export function compileSource(source: string, options: CompileOptions): Compiled {
//     return compileProgram(checkSource(source, { mode: options.mode }), source, options);
// }
//
// /** The same, for a program already checked from `source`. */
// export function compileProgram(
//     program: TypedProgram,
//     source: string,
//     options: Omit<CompileOptions, 'mode'>,
// ): Compiled {
//     const entry = program.units.findLast((u) => !u.definition);
//     if (!entry)
//         throw new CompileError('backend', 'missing-entry', 'No top-level expression to run');
//     try {
//         const concrete = compileConcreteProgram(
//             program,
//             options.target,
//             [{ unit: entry.id, arguments: [] }],
//             { specializeLenses: options.specializeLenses },
//         );
//         const language = options.target.abi === 'go' ? 'go' : 'c';
//         return {
//             program,
//             concrete,
//             language,
//             code: language === 'go' ? emitGo(concrete) : emitC(concrete),
//         };
//     } catch (error) {
//         throw backendError(error, source, program);
//     }
// }
//
// /** A top-level definition exported to the host; generic ones need type arguments. */
// export type HostExport = { name: string; symbol?: string; typeArguments?: SemanticType[] };
// export type CompiledLibrary = {
//     program: TypedProgram;
//     concrete: ConcreteProgram;
//     code: string;
//     /** C declarations for the host: exports, handle types and disposal functions. */
//     header: string;
// };
//
// /**
//  * Compile definitions into a C library with a host ABI and header (see the C
//  * backend's host export notes). The library has no `main` and prints nothing.
//  */
// function holdsLinearClosure(type: SemanticType): boolean {
//     switch (type.tag) {
//         case 'fn':
//             return type.capture === 'linear';
//         case 'con':
//             return type.args.some(holdsLinearClosure);
//         case 'tuple':
//             return type.items.some(holdsLinearClosure);
//         case 'record':
//             return (
//                 type.fields.some((f) => holdsLinearClosure(f.type)) ||
//                 (!!type.rest && holdsLinearClosure(type.rest))
//             );
//         case 'union':
//             return holdsLinearClosure(type.row);
//         case 'variable':
//         case 'needs':
//             return false;
//     }
// }
//
// /**
//  * What calling an export, or a function it returns, can throw. Undefined if nothing can:
//  * what its parameters throw is the program's to pass on, which the first case covers.
//  */
// function errorsOf(type: SemanticType): string[] | undefined {
//     switch (type.tag) {
//         case 'fn': {
//             const row = type.throws;
//             if (row) return row.tag === 'record' ? row.fields.map((f) => f.name) : [];
//             return type.result.tag === 'plain' ? errorsOf(type.result.value) : undefined;
//         }
//         case 'tuple':
//             return type.items.map(errorsOf).find((v) => v !== undefined);
//         case 'record':
//             return type.fields.map((f) => errorsOf(f.type)).find((v) => v !== undefined);
//         default:
//             return undefined;
//     }
// }
//
// export function compileLibrary(
//     source: string,
//     options: {
//         target: TargetConfig;
//         exports: readonly HostExport[];
//         specializeLenses?: readonly string[];
//         mode?: Mode;
//     },
// ): CompiledLibrary {
//     const program = checkSource(source, { mode: options.mode });
//     if (options.target.abi !== 'c11')
//         throw new CompileError('backend', 'unsupported-export', 'Host exports use the C ABI');
//     if (!options.exports.length)
//         throw new CompileError('backend', 'missing-export', 'No definitions to export');
//     const roots = options.exports.map((e) => {
//         const unit = program.units.find((u) => u.definition === `unit/definition/${e.name}`);
//         if (!unit)
//             throw new CompileError(
//                 'backend',
//                 'unknown-export',
//                 `No top-level definition ${e.name}`,
//             );
//         const type = unit.signature.type;
//         if (type.tag !== 'fn')
//             throw new CompileError('backend', 'unsupported-export', `${e.name} is not a function`);
//         if (type.result.tag === 'plain' && holdsLinearClosure(type.result.value))
//             throw new CompileError(
//                 'backend',
//                 'unsupported-export',
//                 `${e.name} returns a closure that must be called, which a host could drop instead`,
//             );
//         const thrown = errorsOf(type);
//         if (thrown)
//             throw new CompileError(
//                 'backend',
//                 'unsupported-export',
//                 `${e.name} can throw ${thrown.join(', ') || 'errors'}${type.throws ? '' : ', through a function it returns'}, which a host cannot catch yet`,
//             );
//         if (type.needs?.tag === 'needs')
//             throw new CompileError(
//                 'backend',
//                 'unsupported-export',
//                 `${e.name} needs ${type.needs.entries.map((n) => n.name).join(', ')}, which a host cannot supply yet`,
//             );
//         const args = withEmptyNeeds(unit.signature, e.typeArguments ?? []);
//         if (args.length !== unit.signature.quantified.length)
//             throw new CompileError(
//                 'backend',
//                 'unsupported-export',
//                 `Export ${e.name} needs ${unit.signature.quantified.length} type argument(s)`,
//             );
//         return {
//             unit: unit.id,
//             arguments: args,
//             parameters: type.args.map((a) =>
//                 a.tag === 'plain'
//                     ? ({ kind: 'data' } as const)
//                     : ({ kind: 'lens', topology: { kind: 'thin' } } as const),
//             ),
//         };
//     });
//     try {
//         const concrete = compileConcreteProgram(program, options.target, roots, {
//             specializeLenses: options.specializeLenses,
//         });
//         const unit = lowerC(concrete, {
//             exports: options.exports.map((e, entry) => ({
//                 symbol: e.symbol ?? `laminar_${e.name}`,
//                 entry,
//             })),
//         });
//         const header = [
//             '#ifndef LAMINAR_H',
//             '#define LAMINAR_H',
//             ...unit.header!,
//             '#endif',
//             '',
//         ].join('\n');
//         return { program, concrete, code: printC(unit), header };
//     } catch (error) {
//         throw backendError(error, source, program);
//     }
// }
//
import { CompileError, backendError, checkSource, resolvePolicy } from './frontend.ts';
import { lowerLinearProgram } from './linear-ir/lower-linear.ts';
import { verifyLinearProgram } from './linear-ir/verify-linear.ts';
import type { LinearProgram } from './linear-ir/linear-ir.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import type { ConcreteProgram } from './concrete-ir/concrete-ir.ts';
import { compileConcreteProgram } from './concrete-ir/lower-concrete.ts';
import { withEmptyNeeds } from './specialize/specialize.ts';
import type { TargetConfig } from './backend/target.ts';
import { emitC } from './backends/c/emit.ts';
import { lowerC } from './backends/c/lower.ts';
import { printC } from './backends/c/syntax.ts';
import type { SemanticType } from './frontend/elaborated.ts';
import { emitGo } from './backends/go/emit.ts';
import type { Mode } from './frontend/mode.ts';

export { CompileError, checkSource, resolvePolicy } from './frontend.ts';
export { buildCompiled } from './build.ts';
export type { CompileStage, SourceLocation } from './frontend.ts';

export type CompileOptions = {
    target: TargetConfig;
    specializeLenses?: readonly string[];
    mode?: Mode;
};
export type Compiled = {
    program: TypedProgram;
    concrete: ConcreteProgram;
    language: 'c' | 'go';
    code: string;
};

/**
 * Check, specialize and emit. The entry is the last top-level expression; its result
 * is printed by the generated test adapter. Emission never invokes a compiler, and
 * symbol names depend only on the program and target.
 */
export function compileSource(source: string, options: CompileOptions): Compiled {
    return compileProgram(checkSource(source, { mode: options.mode }), source, options);
}

/** The same, for a program already checked from `source`. */
export function compileProgram(
    program: TypedProgram,
    source: string,
    options: Omit<CompileOptions, 'mode'>,
): Compiled {
    const entry = program.units.findLast((u) => !u.definition);
    if (!entry)
        throw new CompileError('backend', 'missing-entry', 'No top-level expression to run');
    try {
        const concrete = compileConcreteProgram(
            program,
            options.target,
            [{ unit: entry.id, arguments: [] }],
            { specializeLenses: options.specializeLenses },
        );
        const language = options.target.abi === 'go' ? 'go' : 'c';
        return {
            program,
            concrete,
            language,
            code: language === 'go' ? emitGo(concrete) : emitC(concrete),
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
    options: { mode?: Mode; onInvalid?: (program: LinearProgram) => void } = {},
): LinearProgram {
    // Shared values would break the single-use rule.
    if (resolvePolicy(source, options.mode).mode === 'dual')
        throw new CompileError(
            'backend',
            'unsupported-linear',
            'The linear backend does not support dual mode',
        );
    const program = checkSource(source, { mode: options.mode });
    try {
        const linear = lowerLinearProgram(program);
        try {
            verifyLinearProgram(linear);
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
    concrete: ConcreteProgram;
    code: string;
    /** C declarations for the host: exports, handle types and disposal functions. */
    header: string;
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
    options: {
        target: TargetConfig;
        exports: readonly HostExport[];
        specializeLenses?: readonly string[];
        mode?: Mode;
    },
): CompiledLibrary {
    const program = checkSource(source, { mode: options.mode });
    if (options.target.abi !== 'c11')
        throw new CompileError('backend', 'unsupported-export', 'Host exports use the C ABI');
    if (!options.exports.length)
        throw new CompileError('backend', 'missing-export', 'No definitions to export');
    const roots = options.exports.map((e) => {
        const unit = program.units.find((u) => u.definition === `unit/definition/${e.name}`);
        if (!unit)
            throw new CompileError(
                'backend',
                'unknown-export',
                `No top-level definition ${e.name}`,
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
        const concrete = compileConcreteProgram(program, options.target, roots, {
            specializeLenses: options.specializeLenses,
        });
        const unit = lowerC(concrete, {
            exports: options.exports.map((e, entry) => ({
                // A member's dot is no part of a C name. Two exports that this gives one
                // symbol are refused, and either can be given a `symbol` of its own.
                symbol: e.symbol ?? `laminar_${e.name.replaceAll('.', '_')}`,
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
        return { program, concrete, code: printC(unit), header };
    } catch (error) {
        throw backendError(error, source, program);
    }
}
