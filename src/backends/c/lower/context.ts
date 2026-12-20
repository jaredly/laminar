import type { Expr } from '@/src/backend/imperative/code.ts';
import type { CBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import type { Declaration, References } from '@/src/backend/reachable.ts';
import type { ConcreteLayout, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { CNames } from '../names.ts';
import type { Data, Storage, View } from '../storage.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';
import type { Locals } from '@/src/backend/imperative/locals.ts';

/**
 * The closures and shared state that `lowerC`'s families read. `lowerC` builds one of these
 * and passes it to each family, which destructures what it needs. Functions are the closures
 * `lowerC` defines (or forwarding arrows to later ones), so they read its `let` state as before.
 */
export type LowerContext = {
    use: <T extends string>(name: T) => T;
    spelling: (id: string) => string;
    type: (id: string) => string;
    element: (id: string) => string;
    cc: (strings: TemplateStringsArray, ...parts: unknown[]) => Expr;
    cText: (strings: TemplateStringsArray, ...parts: unknown[]) => string;
    zero: (id: string) => Expr;
    refs: References;
    declarations: (string | Declaration)[];
    helpers: TranslationUnit['functions'];
    usesImport: (name: string) => boolean;
    drop: (data: Data, body: Statement[]) => void;
    duplicate: (expr: Expr, id: string) => Expr;
    field: (expr: Expr, n: number) => Expr;
    joinCode: (parts: readonly unknown[], separator: string) => Expr;
    layout: (id: string) => ConcreteLayout;
    layouts: Map<string, ConcreteLayout>;
    payload: (expr: Expr, id: string, n: number) => Expr;
    tagValue: (id: string, n: number) => string;
    unit: ConcreteLayout;
    star: (operand: Expr) => Expr;
    onlyCase: (id: string) => { boxed: boolean; layout: string; name: string } | undefined;
    variantField: (expr: Expr, n: number) => Expr;
    tagOf: (id: string, name: string) => number;
    /** The union helper names already generated, by kind and layout. */
    unionHelpers: Map<string, string>;
    variant: (id: string, n: number) => { boxed: boolean; layout: string; name: string };
    unsupported: (message: string) => never;
    imports: string[];
    dot: (base: Expr, name: string) => Expr;
    program: ConcreteProgram;
    packageNames: CNames;
    tagText: (name: string) => Expr;
    /** The C name of each function, by concrete code id. */
    codes: Map<string, string>;
    /** The return type of a function with an ABI, which an error union names. */
    returns: (abi: { result: string; error?: string }) => string;
    /** The boundary options of a library or host program, when it has one. */
    boundary: CBoundaryOptions | undefined;
    /** The locals of the function being lowered, if one is. */
    readonly activeLocals: Locals | undefined;
    member: (name: string) => Expr;
    returning: (abi: { result: string; error?: string }, value: Expr) => Expr;
    /** The types and typedefs a lens context or restoration needs, emitted after the rest. */
    auxTypes: Declaration[];
    /** The name of each dispose wrapper's function, by wrapper id. */
    disposers: Map<string, string>;
    readonly storage: Storage;
    read: (data: Data, id: string) => Expr;
    endpoint: (id: string, which: 'read' | 'replacement') => string;
    incoming: (expression: Expr, id: string) => View;
    flush: (expression: Expr, id: string, data: Data, body: Statement[]) => void;
    /** Whether the program imports `slice`. */
    slices: boolean;
    vectorHelper: (
        kind: string,
        id: string,
        result: () => string,
        parameters: () => string,
        generate: (body: Statement[]) => void,
    ) => string;
    vectorSlice: (id: string) => string;
    swapElements: (id: string, result: string) => string;
    vectorPush: (id: string) => string;
    vectorArray: (id: string) => string;
    vectorAt: (id: string) => string;
    pairHelper: (kind: string, id: string, generate: (body: Statement[]) => void) => string;
    isDirect: (kind: string) => boolean;
    equalValues: (left: Expr, right: Expr, id: string) => Expr;
    simpleNative: (
        op: string,
        args: Expr[],
        result: string,
        parameters: readonly string[],
    ) => Expr | undefined;
    reaches: (id: string) => boolean;
    print: (expr: Expr, id: string, body: Statement[]) => void;
    shareValue: (expr: Expr, id: string) => Expr;
    sumParts: (id: string) =>
        | {
              union: string;
              pointers: { name: string; variant: number; index: number; layout: string }[];
          }
        | undefined;
    sumValue: (expression: Expr, id: string) => Expr;
    sumWriteBack: (expression: Expr, id: string, replacement: Expr, body: Statement[]) => void;
    /** The next number for a helper function made for a lens context or restoration. */
    nextHelper: () => number;
    /** The next number for the name of a raised error value. */
    nextRaised: () => number;
    backingTypes: Map<string, string>;
    noFinish: (_body: Statement[]) => void;
    takesEnvironment: (id: string) => boolean;
    wrapperFunction: (id: string) => string;
    resultAdapters: Map<string, string>;
    nativeCodes: Map<string, string>;
    converted: (error: Expr, from: string, to: string) => Expr;
    /** Whether the program is built with optimization. */
    optimize: boolean | undefined;
    unionHelper: (
        kind: UnionHelperKind,
        id: string,
        result: () => string,
        generate: (body: Statement[]) => void,
        parameter?: () => string,
    ) => string;
};
export type UnionHelperKind =
    | 'drop'
    | 'dup'
    | 'share'
    | 'print'
    | 'char_list'
    | 'panic'
    | 'assert'
    | 'round'
    | 'host_print'
    | 'host_write'
    | 'host_key'
    | 'host_random'
    | 'host_input';
