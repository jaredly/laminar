import { isNative } from '@/src/definition-names.ts';
import type {
    CrossingTypes,
    GoBoundaryOptions,
    ReferenceEntry,
    ReferenceOperation,
} from '@/src/backend/boundary-plan.ts';
import type { Published } from '@/src/backend/boundary-published.ts';
import type { HotVersion } from '@/src/backend/hot.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { definitionOrigin } from '@/src/typed-ir/typed-ir.ts';
import { verifyIR } from '@/src/verification.ts';
import { hotReserved } from '../hot-runtime.ts';
import { Code } from './code.ts';
import { onInstance, startHot, type GoHot } from './hot.ts';
import { Layouts } from './layouts.ts';
import { Names } from './names.ts';
import { publish } from './published.ts';
import { Registry } from './registry.ts';

export type GoReferenceOptions = {
    packageName: string;
    /** In the order of the program's entries. */
    entries: readonly ReferenceEntry[];
    /** Every one that is declared, whether or not the program calls it. */
    operations: readonly ReferenceOperation[];
    crossing: CrossingTypes;
    /** Tasks of the program call the host at the same time. */
    scheduler: boolean;
};

export type GoOptions = {
    dispatch?: boolean;
    /** A test build: keeps where the last error was raised, and `main` prints it. */
    recordRaises?: boolean;
    /** Stage-2 synchronous host boundary: conversions, host calls and entry run functions. */
    boundary?: GoBoundaryOptions;
    /** A host boundary that passes the program's own values (ABI 3). Never with `boundary`. */
    reference?: GoReferenceOptions;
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
    /** The variable of `GoOptions.recordRaises`, which holds an origin. */
    readonly raisedAt?: string;
    /** What a host shares with the program, if values cross to it unchanged. */
    readonly reference?: GoReference;
};
export type GoReference = {
    readonly published: Published;
    /** What the host does for the program, by the identity of the operation. */
    readonly operations: ReadonlyMap<string, ReferenceOperation>;
    /** See `GoReferenceOptions.scheduler`. */
    readonly scheduler: boolean;
};

/** The file before anything is declared. Refuses imports that Go does not have. */
export function startModule(
    program: ConcreteProgram,
    { boundary, hot, reference, recordRaises }: GoOptions = {},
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
    const published =
        reference &&
        publish(layouts, reference.crossing, [...reference.entries, ...reference.operations]);
    const started = hot && startHot(hot, program, (boundary ?? reference)!.packageName);
    const scheduler = !!reference?.scheduler;
    const work = scheduler ? onInstance({ hot: started }, 'work') : undefined;
    const avoid = [...(hot ? hotReserved : []), ...(boundary?.takenNames ?? [])];
    const names = new Names(layouts, avoid, published, work);
    return {
        layouts,
        names,
        code: new Code(names, layouts),
        registry: new Registry(names, imports),
        ...(started ? { hot: started } : {}),
        ...(recordRaises ? { raisedAt: names.package.unique('lmRaisedAt') } : {}),
        ...(published && {
            reference: {
                published,
                scheduler,
                operations: new Map(reference.operations.map((o) => [o.definition, o])),
            },
        }),
    };
}
