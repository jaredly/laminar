import type { Expr } from '@/src/backend/imperative/code.ts';
import type {
    ConcreteABI,
    ConcreteBlock,
    ConcreteInstruction,
    ConcreteProgram,
} from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import type { ErrorRoute } from '@/src/optimized-ir/errors.ts';
import type { IRFunction, IRPattern, SlotRef, UnwindStep } from '@/src/typed-ir/typed-ir.ts';
import type { GoLocals } from '../locals.ts';
import type { Cell, Data, Expression, Leaf, View } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import type { JoinGroup, PendingJoin, Writeback } from '../writeback.ts';

export type Completion = (body: Statement[]) => void;
/**
 * `forwarded`: the lens is an existing runtime lens whose restoration is entirely its own
 * callback or direct write. `rest` is what must still run after it (argument backing, block
 * cleanup); a function may return it as is when `rest` emits nothing.
 */
export type Lens = {
    view: View;
    finish: Completion;
    forwarded?: { expression: Expr; rest: Completion };
};
export const noFinish = (_body: Statement[]) => {};
/** Where an error goes: the nearest `try` being lowered, or out of the function. */
export type Handler = {
    label: string;
    error: string;
    failed: string;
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
 * How a lens-valued case can return its arm's lens as a runtime lens, so the function
 * returns whichever arm ran with no selector and no copied contents: `struct` when the
 * arm already is one (a call result, or a pointer into storage that outlives the frame)
 * and nothing else has to run, or `closure` when the arm's own restoration, the
 * enclosing cleanup and the incoming lenses' write-back become its callback. `after` is
 * the storage state once the arm's restoration has run.
 */
export type ForwardPlan = {
    kind: 'struct' | 'closure';
    expression?: Expr;
    after: Map<Cell, Data>;
};
/** An instruction that defines a value: the rest are handled where the block is walked. */
export type Lowerable = Exclude<ConcreteInstruction, { op: 'bind' | 'borrow' | 'trap' | 'give' }>;
/** The value an instruction defined, and the constructor payload it was built from, if any. */
export type Lowered = {
    expr: Expression;
    constructed: { name: string; payload: Data } | undefined;
};

/**
 * The state and closures of the function being lowered, which the families in `lower/` share.
 * `lowerGo` builds one per function. Members a family defines are forwarding arrows in it, so
 * a family reads them as they are when it calls them.
 */
export type FunctionContext = {
    /** The function being lowered. */
    c: ConcreteProgram['code'][number];
    locals: GoLocals;
    checkedResults: { name: string; bind: (needed: boolean) => void }[];
    parameterNames: string[];
    bindingName: (slot: SlotRef) => string | undefined;
    versionName: (base: string) => string;
    hint: (
        i: Extract<ConcreteInstruction, { out: unknown }>,
        lensSlot: (id: string) => SlotRef | undefined,
    ) => string | undefined;
    values: Map<string, Expression>;
    pendingJoins: WeakMap<object, PendingJoin>;
    writebacks: Writeback[];
    // Known tuple components remain logical data until a consumer needs
    // their representation. A projection need not build discarded siblings.
    dataValues: Map<string, Data>;
    /** Spellings of literal constants. */
    constants: Set<string>;
    lenses: Map<string, Lens>;
    places: Map<string, View>;
    loans: Map<string, Lens>;
    enterFocus: (
        value: string,
        arm: {
            pattern: IRPattern;
            place: string;
            loan: string;
            form: 'in-place' | 'rebuild';
        },
        subject: Data,
        body: Statement[],
    ) => void;
    /** Owned lenses this function was handed, by place, until it ends or moves them. */
    held: Map<string, Lens>;
    source: IRFunction | undefined;
    ownsParameter: (n: number) => boolean;
    fresh: () => string;
    declare: (id: string, expression: Expr, body: Statement[], name?: string) => string;
    defer: (
        id: string,
        compute: (into: Statement[]) => Expr,
        body: Statement[],
        name?: string,
        pure?: boolean,
        inline?: boolean,
        load?: boolean,
    ) => Leaf;
    phi: (
        id: string,
        inputs: { data: Data; body: Statement[] }[] | (() => { data: Data; body: Statement[] }[]),
        body: Statement[],
        group?: JoinGroup,
    ) => Data;
    snapshot: (data: Data, id: string, body: Statement[], name?: string) => Data;
    copyRead: (data: Data, id: string, body: Statement[], name: string, shared: boolean) => Data;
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
        matched?: Leaf,
    ) => Opened;
    openScattered: (
        p: IRPattern & { kind: 'constructor' },
        data: Leaf,
        from: string,
        n: number,
        body: Statement[],
    ) => Opened;
    parameters: { expression: Expr; layout: string; view: View }[];
    physicalLenses: { expression: Expr; layout: string; data: Data }[];
    setup: Statement[];
    /** Storage cells that are a focus view over its owner's own storage. */
    inPlaceCells: Set<Cell>;
    /** The live leaf an in-place field had before a move emptied it, by cell and path. */
    homes: Map<Cell, Map<string, Data>>;
    rememberHome: (view: View) => void;
    home: (view: View) => Data | undefined;
    through: (address: Expr) => Expr;
    writeBack: (before: Data, after: Data, id: string, body: Statement[]) => void;
    bind: (p: IRPattern, data: Data, body?: Statement[]) => undefined;
    flushParameters: (body: Statement[]) => void;
    matches: (p: IRPattern, data: Data, id: string) => Expr;
    irrefutable: (p: IRPattern) => boolean;
    emitMatch: (
        patterns: IRPattern[],
        data: Data,
        id: string,
        arms: { nested: Statement[] }[],
        body: Statement[],
    ) => void;
    ref: (s: SlotRef) => View;
    homogeneous: (id: string) => boolean;
    sameStorage: (a: Data, b: Data) => boolean;
    adapt: (
        lens: Lens,
        id: string,
        escapes: boolean,
        body: Statement[],
    ) => { expression: Expr; finish: (body: Statement[]) => void };
    /** The union a scattered lens denotes, built by statements into `into`; returns its name. */
    sumUnion: (expression: Expr, id: string, into: Statement[]) => string;
    runtimeLens: (name: string, id: string, after: (body: Statement[]) => void) => Lens;
    literal: (v: unknown, id: string) => Expr;
    outputLayouts: Map<string, string>;
    outputTypes: Map<string, SemanticFlow>;
    movesArgument: (value: string, n: number) => boolean;
    lensSlots: Map<string, SlotRef>;
    own: ConcreteABI;
    handlers: Handler[];
    /** Lens-valued instructions whose result is the function's returned lens. */
    returned: Set<string>;
    /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
    enclosingFinishes: Completion[];
    /** Enclosing cleanup a forwarding join already ran inside each arm's restoration. */
    consumed: Set<Completion>;
    count: (s: Statement[]) => number;
    closureLens: (
        lens: Lens,
        layoutId: string,
        body: Statement[],
        flushIncoming: boolean,
    ) => string;
    forwardable: (lens: Lens, arm: { restored?: unknown[] }, id: string) => ForwardPlan | undefined;
    leave: (
        error: Expr,
        from: string,
        steps: readonly UnwindStep[],
        output: Statement[],
        before?: (body: Statement[]) => void,
        uncaught?: boolean,
    ) => void;
    joinStorage: (
        paths: { nested: Statement[]; state: Map<Cell, Data> }[],
        before: Map<Cell, Data>,
        declarations: Statement[],
        group?: JoinGroup,
        scoped?: boolean,
    ) => void;
    forgetGone: (
        paths: { state: Map<Cell, Data>; lenses: Map<string, Lens>[] }[],
        entering: Map<string, Lens>[],
    ) => void;
    block: (b: ConcreteBlock, output: Statement[]) => Expression;
};
