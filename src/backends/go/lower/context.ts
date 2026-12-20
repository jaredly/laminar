import type { ConcreteLayout, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { GoBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import type { Declaration, References } from '@/src/backend/reachable.ts';
import type { GoNames } from '../names.ts';
import type { Statement, GoFunction } from '../syntax.ts';
import type { Data, Storage, View } from '../storage.ts';
import type { GoLocals } from '../locals.ts';

/**
 * The closures and shared state that `lowerGo`'s families read. `lowerGo` builds one of these
 * and passes it to each family, which destructures what it needs. Entries that `lowerGo`
 * defines later are forwarding arrows, so they read its state as it is when they are called.
 */
export type LowerContext = {
    program: ConcreteProgram;
    use: <T extends string>(name: T) => T;
    pkg: (path: string) => void;
    addHelper: (name: string, make: () => GoFunction, into?: GoFunction[]) => void;
    go: (strings: TemplateStringsArray, ...parts: unknown[]) => Expr;
    goText: (strings: TemplateStringsArray, ...parts: unknown[]) => string;
    joinCode: (parts: readonly unknown[], separator?: string) => Expr;
    field: (name: string) => Expr;
    tagText: (name: string) => Expr;
    dot: (base: Expr, name: string) => Expr;
    star: (operand: Expr) => Expr;
    layout: (id: string) => ConcreteLayout;
    variant: (id: string, n: number) => { boxed: boolean; layout: string };
    tagOf: (id: string, name: string) => number;
    payload: (expr: Expr, id: string, n: number) => Expr;
    tagValue: (id: string, n: number) => string;
    type: (id: string) => string;
    element: (id: string) => string;
    zero: (id: string) => Expr;
    copyValue: (expr: Expr, id: string) => Expr;
    vectorHelper: (kind: string, id: string, make: (name: string) => GoFunction) => string;
    hostImports: Set<string>;
    packageNames: GoNames;
    unsupported: (message: string) => never;
    refs: References;
    /** The locals of the function being lowered, if one is. */
    readonly activeLocals: GoLocals | undefined;
    onlyCase: (id: string) => { boxed: boolean; layout: string } | undefined;
    sumParts: (id: string) =>
        | {
              union: string;
              pointers: { name: string; variant: number; index: number; layout: string }[];
          }
        | undefined;
    sumValue: (expression: Expr, id: string) => Expr;
    charList: (result: string) => string;
    declarePackage: (name: string, text: string, dependencies?: readonly string[]) => number;
    equalValues: (left: Expr, right: Expr, id: string) => Expr;
    vectorSlice: (id: string) => string;
    swapElements: (id: string) => string;
    writeBytes: (id: string) => string;
    vectorArray: (id: string) => string;
    stringPart: (kind: string, value: Expr) => Expr;
    /** The Go name of each function, by concrete code id. */
    codes: Map<string, string>;
    helpers: GoFunction[];
    returning: (abi: { error?: string }, value: Expr) => Expr;
    unit: ConcreteLayout;
    readonly storage: Storage;
    read: (data: Data, id: string) => Expr;
    endpoint: (id: string, which: 'read' | 'replacement') => string;
    incoming: (expression: Expr, id: string) => View;
    flush: (expression: Expr, id: string, data: Data, body: Statement[]) => void;
    declareOnce: (name: string, text: string, uses?: readonly string[]) => string;
    hostFunction: (name: string, make: () => GoFunction) => string;
    table: () => void;
    simpleNative: (
        op: string,
        args: Expr[],
        result: string,
        parameters?: readonly string[],
    ) => Expr | undefined;
    /** The unit value as a deferred leaf: spelled (and its type mentioned) only if something reads it. */
    unitLeaf: { expression: () => Expr; key: string };
    display: (id: string, expr: Expr, nested?: boolean) => Expr;
    reachesHeap: (id: string) => boolean;
    readonly callableEntries: Map<string, string>;
    readonly nativeCodes: Map<string, string>;
    readonly resultAdapters: Map<string, Expr>;
    sumWriteBack: (expression: Expr, id: string, replacement: Expr, body: Statement[]) => void;
    backingTypes: Map<string, string>;
    /** The next number for a helper function made for a lens context or restoration. */
    nextHelper: () => number;
    /** The next number for the name of a raised error value. */
    nextRaised: () => number;
    nativeParameters: (w: { abi: string }) => readonly string[];
    wrapperUsesEnvironment: (id: string) => boolean;
    vectorAt: (id: string) => string;
    vectorUnsliced: (id: string) => string;
    converted: (error: Expr, from: string, to: string) => Expr;
    print: (expr: Expr, id: string, body: Statement[]) => void;
    /** The package-level declarations, in the order they were added. */
    declarations: Declaration[];
    codeById: ReadonlyMap<string, ConcreteProgram['code'][number]>;
    callCode: (id: string, environment: () => Expr, args: Expr[]) => Expr;
    layouts: Map<string, ConcreteLayout>;
    returns: (abi: { result: string; error?: string }) => string;
    /** The boundary options of a host program, when it has one. */
    boundary: GoBoundaryOptions | undefined;
};
