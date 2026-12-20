import type { ConcreteLayout, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { GoBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import type { Declaration, References } from '@/src/backend/reachable.ts';
import type { GoNames } from '../names.ts';
import type { GoFunction } from '../syntax.ts';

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
    /** The package-level declarations, in the order they were added. */
    declarations: Declaration[];
    codeById: ReadonlyMap<string, ConcreteProgram['code'][number]>;
    callCode: (id: string, environment: () => Expr, args: Expr[]) => Expr;
    layouts: Map<string, ConcreteLayout>;
    returns: (abi: { result: string; error?: string }) => string;
    /** The boundary options of a host program, when it has one. */
    boundary: GoBoundaryOptions | undefined;
};
