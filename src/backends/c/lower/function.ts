import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Locals } from '@/src/backend/imperative/locals.ts';
import { isLocal, isScope, mapScope } from '@/src/backend/imperative/statements.ts';
import type {
    ConcreteABI,
    ConcreteBlock,
    ConcreteInstruction,
    ConcreteProgram,
} from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import type { ErrorRoute } from '@/src/optimized-ir/errors.ts';
import type { IRFunction, IRPattern, SlotRef, UnwindStep } from '@/src/typed-ir/typed-ir.ts';
import type { Cell, Data, Leaf, View } from '../storage.ts';
import type { Statement } from '../syntax.ts';

export type Completion = (body: Statement[]) => void;
/**
 * `forwarded`: the lens is an existing runtime lens struct whose restoration is entirely its
 * own callback or direct write. `rest` is what must still run after it (argument backing,
 * block cleanup); a function may return the struct as is when `rest` emits nothing.
 */
export type Lens = {
    view: View;
    finish: Completion;
    forwarded?: { expression: string; rest: Completion };
};
export type Variable = { name: string; type: string; layout?: string };
/** Where an error goes: the nearest `try` being lowered, or out of the function. */
export type Handler = {
    label: string;
    error: string;
    layout: string;
    forwarding: readonly ErrorRoute[];
    /** Each way into the handler, with the storage it arrives with. */
    edges: {
        nested: Statement[];
        state: Map<Cell, Data>;
        lenses: Map<string, Lens>[];
    }[];
};
/** What a focus arm borrows at one position, and what ending the focus leaves there. */
export type Opened = {
    view: Data;
    /** The position's new value, in the layout `to`, from the view's final contents. */
    close: (view: Data, to: string, body: Statement[]) => Data;
};
/**
 * How a lens-valued case can return its arm's lens as a runtime lens struct, so the
 * function returns whichever arm ran with no selector and no copied contents:
 * `struct` when the arm already is one (a call result, or a pointer into storage
 * that outlives the frame) and nothing else has to run, or `closure` when the arm's
 * own restoration becomes its struct's callback. Either needs the rest of the
 * function (enclosing cleanup and the incoming lenses' write-back) to emit nothing.
 * `after` is the storage state once the arm's restoration has run, which is the
 * state the join then continues from.
 */
export type ForwardPlan = {
    kind: 'struct' | 'closure';
    expression?: Expr;
    after: Map<Cell, Data>;
};

/** An instruction that defines a value: the rest are handled where the block is walked. */
export type Lowerable = Exclude<ConcreteInstruction, { op: 'bind' | 'borrow' | 'trap' | 'give' }>;
/** The value an instruction defined, and what the shared passes may do with it. */
export type Lowered = { expr: Expr; pure: boolean; removable: boolean; effect: boolean };

/**
 * The state and closures of the function being lowered, which the families in `lower/` share.
 * `lowerC` builds one per function. Members a family defines are forwarding arrows in it, so a
 * family reads them as they are when it calls them.
 */
export type FunctionContext = {
    /** The function being lowered. */
    c: ConcreteProgram['code'][number];
    // A value nothing reads is never spelled, so it mentions no types.
    values: Map<string, Expr | (() => Expr)>;
    lenses: Map<string, Lens>;
    places: Map<string, View>;
    locals: Locals;
    /** How many restoration contexts this function has made. */
    contexts: number;
    fresh: () => string;
    sources: string[];
    bindingName: (slot: SlotRef) => string | undefined;
    versionName: (base: string) => string;
    hint: (
        i: Extract<ConcreteInstruction, { out: unknown }>,
        lensSlot: (id: string) => SlotRef | undefined,
    ) => string | undefined;
    parameterNames: string[];
    variables: Variable[];
    lensSlots: Map<string, SlotRef>;
    own: ConcreteABI;
    handlers: Handler[];
    /** Owned lenses this function was handed, by place, until it ends or moves them. */
    held: Map<string, Lens>;
    source: IRFunction | undefined;
    ownsParameter: (n: number) => boolean;
    declaredLayouts: Map<string, string>;
    mentionDeclared: <T extends Statement[]>(body: T) => T;
    declare: (
        id: string,
        expression: Expr,
        body: Statement[],
        name?: string,
        options?: { pure?: boolean; inline?: boolean; effect?: boolean },
    ) => string;
    cell: (name: string, ctype: string, init: Expr | undefined, body: Statement[]) => string;
    setup: Statement[];
    /** Storage cells that are a focus view over its owner's own storage. */
    inPlaceCells: Set<Cell>;
    /** The live leaf an in-place field had before a move emptied it, by cell and path. */
    homes: Map<Cell, Map<string, Data>>;
    rememberHome: (view: View) => void;
    home: (view: View) => Data | undefined;
    through: (leaf: Leaf) => Expr;
    writeBack: (before: Data, after: Data, id: string, body: Statement[]) => void;
    bind: (p: IRPattern, data: Data, body?: Statement[], dynamic?: boolean) => undefined;
    copied: (data: Data, body: Statement[]) => Data;
    nothing: () => Data;
    fieldLayout: (id: string, n: number) => string;
    settle: (before: Data, after: Data, body: Statement[]) => Data;
    open: (
        p: IRPattern,
        data: Data,
        from: string,
        body: Statement[],
        inPlace: boolean,
        matched?: Expr,
    ) => Opened;
    openScattered: (
        p: IRPattern & { kind: 'constructor' },
        data: Leaf,
        from: string,
        n: number,
        body: Statement[],
    ) => Opened;
    enterFocus: (
        i: { value: string },
        arm: {
            pattern: IRPattern;
            place: string;
            loan: string;
            form: 'in-place' | 'rebuild';
        },
        subject: Expr,
        body: Statement[],
    ) => void;
    parameters: { expression: string; layout: string; view: View }[];
    /** Incoming lenses as passed, so a call that needs the same lens can forward one. */
    physicalLenses: { expression: string; layout: string; data: Data }[];
    flushParameters: (body: Statement[]) => void;
    ref: (s: SlotRef) => View;
    spelled: (v: Expr | (() => Expr) | undefined) => Expr | undefined;
    value: (id: string) => Expr;
    homogeneous: (id: string) => boolean;
    sameStorage: (a: Data, b: Data) => boolean;
    closureLens: (lens: Lens, layoutId: string, body: Statement[], flush: boolean) => string;
    /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
    enclosingFinishes: ((body: Statement[]) => void)[];
    /** Enclosing cleanup a forwarding join already ran inside each arm's restoration. */
    consumed: Set<(body: Statement[]) => void>;
    count: (s: Statement[]) => number;
    forwardable: (lens: Lens, arm: { restored?: unknown[] }, id: string) => ForwardPlan | undefined;
    adapt: (
        lens: Lens,
        id: string,
        escapes: boolean,
        body: Statement[],
    ) => { expression: string; finish: (body: Statement[]) => void };
    runtimeLens: (name: string, id: string, after: (body: Statement[]) => void) => Lens;
    loans: Map<string, Lens>;
    literal: (v: unknown, id: string) => Expr;
    matches: (p: IRPattern, expr: Expr, id: string) => Expr;
    irrefutable: (p: IRPattern) => boolean;
    emitMatch: (
        patterns: IRPattern[],
        arms: Statement[][],
        subject: Expr,
        id: string,
        body: Statement[],
    ) => void;
    leave: (
        error: Expr,
        from: string,
        steps: readonly UnwindStep[],
        output: Statement[],
        before?: (body: Statement[]) => void,
        uncaught?: boolean,
    ) => void;
    joinPaths: (
        paths: { nested: Statement[]; state: Map<Cell, Data> }[],
        before: Map<Cell, Data>,
        declarations: Statement[],
    ) => void;
    forgetGone: (
        paths: { state: Map<Cell, Data>; lenses: Map<string, Lens>[] }[],
        entering: Map<string, Lens>[],
    ) => void;
    block: (b: ConcreteBlock, body: Statement[]) => Expr;
    outputLayouts: Map<string, string>;
    outputTypes: Map<string, SemanticFlow>;
    movesArgument: (value: string, n: number) => boolean;
    sharedValues: Set<string>;
    returned: Set<string>;
};
/** -Wall -Werror rejects unread locals and parameters; mark exactly those as used. */
export function suppressUnused(
    locals: Locals,
    body: Statement[],
    parameters: readonly string[],
): Statement[] {
    const used = locals.reads(body);
    const walk = (array: Statement[]): Statement[] =>
        array.flatMap((s): Statement[] => {
            if (Array.isArray(s)) return [walk(s)];
            if (isLocal(s) && s.kind === 'local' && !used.has(s.name))
                return [s, locals.template`(void)${s.name};`];
            if (isScope(s)) return [mapScope(s, (e) => e, walk)];
            return [s];
        });
    return [
        ...parameters.filter((n) => !used.has(n)).map((n) => locals.template`(void)${n};`),
        ...walk(body),
    ];
}
