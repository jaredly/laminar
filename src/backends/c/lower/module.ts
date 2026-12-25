import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import type { CBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import type { HotVersion } from '@/src/backend/hot.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { definitionOrigin } from '@/src/typed-ir/typed-ir.ts';
import { verifyIR } from '@/src/verification.ts';
import { importReserved } from '../names.ts';
import { Code } from './code.ts';
import { hotReserved } from './hot.ts';
import { Layouts } from './layouts.ts';
import { Names } from './names.ts';
import { Registry } from './registry.ts';
import { isNative, withoutNativePrefix } from '@/src/definition-names.ts';

/** A host export: the program entry at `entry` becomes the public C function `symbol`. */
export type CExport = { symbol: string; entry: number };

export type COptions = {
    exports?: readonly CExport[];
    optimize?: boolean;
    dispatch?: boolean;
    /** Stage-2 synchronous host boundary: generated wire marshalling and entry guards. */
    boundary?: CBoundaryOptions;
    /** Count allocations, reference counts and copies, for tests (`counters.ts`). */
    counters?: boolean;
    /** Lets a running program replace functions. The boundary's headers must have `hot.h`. */
    hot?: HotVersion;
};

/**
 * What lowering reads and grows for one translation unit. Most operations on a value need all
 * four, since they name types, look into layouts, build expressions and make helpers. A function
 * that needs only one takes that one.
 */
export type CLowering = {
    readonly layouts: Layouts;
    readonly names: Names;
    readonly code: Code;
    readonly registry: Registry;
    /** Whether the unit counts what it does (`COptions.counters`). */
    readonly counters: boolean;
};

/** The unit before anything is declared. Refuses imports that C does not have. */
export function startModule(program: ConcreteProgram, options: COptions): CLowering {
    if (verifyIR) verifyConcreteProgram(program);
    // Every import reaching C must be registered, implemented and available on the target.
    const imports: string[] = [];
    for (const entry of program.semantic.program.imports) {
        const definition = runtimeDefinition(program.semantic.program, entry.definition);
        if (!isNative(definition)) continue;
        requireImport(
            definition,
            'c',
            program.target,
            definitionOrigin(program.semantic.program, entry.definition),
        );
        imports.push(definition);
    }
    const layouts = new Layouts(program);
    const names = new Names(layouts, [
        ...(options.exports ?? []).map((e) => e.symbol),
        ...(options.hot ? hotReserved : []),
        ...imports.flatMap((d) => importReserved[withoutNativePrefix(d)] ?? []),
    ]);
    return {
        layouts,
        names,
        code: new Code(names, layouts),
        registry: new Registry(names, imports),
        counters: !!options.counters,
    };
}
