import { isNative } from '@/src/definition-names.ts';
import type { GoBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import type { HotVersion } from '@/src/backend/hot.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { definitionOrigin } from '@/src/typed-ir/typed-ir.ts';
import { verifyIR } from '@/src/verification.ts';
import { hotReserved } from '../hot-runtime.ts';
import { Code } from './code.ts';
import { startHot, type GoHot } from './hot.ts';
import { Layouts } from './layouts.ts';
import { Names } from './names.ts';
import { Registry } from './registry.ts';

export type GoOptions = {
    dispatch?: boolean;
    /** Stage-2 synchronous host boundary: conversions, host calls and entry run functions. */
    boundary?: GoBoundaryOptions;
    /** Lets a running program replace functions. The bindings must have `hot.go`. */
    hot?: HotVersion;
};

/**
 * What lowering reads and grows for one file. Most operations on a value need all four, since they
 * name types, look into layouts, build expressions and make helpers. A function that needs only
 * one takes that one.
 */
export type GoLowering = {
    readonly layouts: Layouts;
    readonly names: Names;
    readonly code: Code;
    readonly registry: Registry;
    /** The version being emitted of a program that can be replaced while it runs. */
    readonly hot?: GoHot;
};

/** The file before anything is declared. Refuses imports that Go does not have. */
export function startModule(
    program: ConcreteProgram,
    { boundary, hot }: GoOptions = {},
): GoLowering {
    if (verifyIR) verifyConcreteProgram(program);
    // Every import reaching Go must be registered, implemented and available on the target.
    const imports: string[] = [];
    for (const entry of program.semantic.program.imports) {
        const definition = runtimeDefinition(program.semantic.program, entry.definition);
        if (!isNative(definition)) continue;
        requireImport(
            definition,
            'go',
            program.target,
            definitionOrigin(program.semantic.program, entry.definition),
        );
        imports.push(definition);
    }
    const layouts = new Layouts(program);
    const names = new Names(layouts, hot && hotReserved);
    return {
        layouts,
        names,
        code: new Code(names, layouts),
        registry: new Registry(names, imports),
        ...(hot && boundary ? { hot: startHot(hot, program, boundary.packageName) } : {}),
    };
}
