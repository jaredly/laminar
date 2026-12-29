import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import type {
    CBoundaryOptions,
    CrossingTypes,
    ReferenceEntry,
    ReferenceOperation,
} from '@/src/backend/boundary-plan.ts';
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
import { publish, type Published } from './published.ts';
import { Registry } from './registry.ts';
import { isNative, withoutNativePrefix } from '@/src/definition-names.ts';

/** A host export: the program entry at `entry` becomes the public C function `symbol`. */
export type CExport = { symbol: string; entry: number };

export type CReferenceOptions = {
    /** The generated headers. The first has what `TranslationUnit.published` declares. */
    headers: readonly string[];
    /** In the order of the program's entries. */
    entries: readonly ReferenceEntry[];
    /** Every one that is declared, whether or not the program calls it. */
    operations: readonly ReferenceOperation[];
    crossing: CrossingTypes;
};

export type COptions = {
    exports?: readonly CExport[];
    optimize?: boolean;
    dispatch?: boolean;
    /** A test build: keeps where the last error was raised, and `main` prints it. */
    recordRaises?: boolean;
    /** Stage-2 synchronous host boundary: generated wire marshalling and entry guards. */
    boundary?: CBoundaryOptions;
    /** A host boundary that passes the program's own values (ABI 3). Never with `boundary`. */
    reference?: CReferenceOptions;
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
    /** The global of `COptions.recordRaises`, which holds an origin. */
    readonly raisedAt?: string;
    /** What a host compiles against, if values cross to it unchanged. */
    readonly published?: Published;
    /** What such a host does for the program, by the identity of the operation. */
    readonly operations?: ReadonlyMap<string, ReferenceOperation>;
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
    const published = options.reference && publish(layouts, options.reference);
    const names = new Names(
        layouts,
        [
            ...(options.exports ?? options.boundary?.exports ?? []).map((e) => e.symbol),
            ...(options.reference?.entries ?? []).map((e) => e.symbol),
            ...(options.hot ? hotReserved : []),
            ...imports.flatMap((d) => importReserved[withoutNativePrefix(d)] ?? []),
        ],
        published,
    );
    return {
        layouts,
        names,
        code: new Code(names, layouts),
        registry: new Registry(names, imports),
        counters: !!options.counters,
        ...(options.recordRaises ? { raisedAt: names.package.unique('lm_raised_at') } : {}),
        ...(published
            ? {
                  published,
                  operations: new Map(options.reference!.operations.map((o) => [o.definition, o])),
              }
            : {}),
    };
}
