import type { Expr } from '@/src/backend/imperative/code.ts';
import type { CBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import type { Declaration, References } from '@/src/backend/reachable.ts';
import type { ConcreteLayout, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { CNames } from '../names.ts';
import type { Data } from '../storage.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';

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
