import type { IRBlock, IRValue, Instruction } from '@/src/typed-ir/typed-ir.ts';
import { printStatements, simplifyValues, type Expression, type Statement } from '../syntax.ts';
import type { FunctionState } from './function.ts';
import { actions } from './places.ts';

/** The instruction with a given `op`. */
export type Of<Op extends Instruction['op']> = Extract<Instruction, { op: Op }>;

/** What becomes of a block's result. */
export type Completion =
    | { kind: 'return' | 'delegate' | 'discard' }
    | { kind: 'assign'; target: string };

/**
 * What a block must do after its result is known. `plain` orders all continuation work; lens
 * results run `prepare` now (arm setup) and defer `lens` (restoration and crossed block cleanup).
 */
export type After = {
    readonly plain: string;
    readonly lens: string;
    readonly prepare: string;
    /** `plain` and `lens` are the same work, so that one closure serves for both. */
    readonly sameCompletion: boolean;
};

/** How control leaves a block. */
export type Exit = {
    /** The result is the function's own, so a call of the function here can be a jump. */
    readonly tail: boolean;
    readonly after: After;
    readonly completion: Completion;
};

const nothing: After = { plain: '', lens: '', prepare: '', sameCompletion: true };

/** A block that is the whole body of a callback, and returns its result. */
export const callbackExit: Exit = { tail: false, after: nothing, completion: { kind: 'return' } };

/** A block that ends the function, where `work` is all there is to do after it. */
export function functionExit(tail: boolean, work = ''): Exit {
    const after = { ...nothing, plain: work, lens: work };
    return { tail, after, completion: { kind: 'delegate' } };
}

/**
 * What a block became. One that is already text is `printed`: a single opaque statement, which no
 * later simplification looks into.
 */
export type Rendered = Statement[];

export const printed = (source: string): Rendered => [{ kind: 'opaque', source }];

/**
 * The text of a block that returns. Its statements end in more than opaque text, so one opaque
 * statement alone is a `printed` block, whose text already ends as it must.
 */
export function blockText(block: Rendered): string {
    const [only] = block;
    return block.length === 1 && only!.kind === 'opaque' ? only!.source : printStatements(block);
}

/** Lowers a nested block. Passed in, so that the files of instructions do not need each other. */
export type LowerBlock = (f: FunctionState, block: IRBlock, exit: Exit) => Rendered;

/** The value an instruction gives, which is still to be named. */
export type Value = {
    readonly kind: 'value';
    readonly value: Expression;
    /**
     * Immutable and non-observing, so it can be printed where it is used, and needs no name. Char
     * construction, numeric dictionaries, calls, reads and allocations stay at their instruction.
     */
    readonly inline?: boolean;
    /** The text to mark as reported, where that is not `value` as it prints. */
    readonly source?: string;
};

/** What lowering one instruction came to. */
export type Outcome =
    | Value
    /** It emitted what it needed, or left a recipe for its value. */
    | { readonly kind: 'done' }
    /** It ended the block. */
    | { readonly kind: 'finished'; readonly block: Rendered };

export const opaque = (source: string): Value => ({
    kind: 'value',
    value: { kind: 'opaque', source },
});
export const done: Outcome = { kind: 'done' };
export const finished = (block: Rendered): Outcome => ({ kind: 'finished', block });

/** One block while it is lowered: where it is, and the statements so far. */
export class BlockState {
    private readonly statements: Statement[] = [];
    /**
     * The lenses that are made only where they are used. `f(~p.a.b, { p := q; 1 })` replaces what is
     * in `p` after the first argument, and the lens is of what `p` holds when `f` is called. The
     * checker allows this for a place that is lent directly, and refuses it for a computed lens.
     * `after` names the lenses to make first, and an aggregate that needs no name has no `value`.
     */
    readonly waiting = new Map<string, { after: readonly string[]; out: IRValue; value?: Value }>();

    constructor(
        readonly f: FunctionState,
        readonly block: IRBlock,
        readonly exit: Exit,
    ) {}

    push(...statements: Statement[]): void {
        this.statements.push(...statements);
    }

    emit(source: string): void {
        if (source) this.push({ kind: 'opaque', source });
    }

    /** Declares the variable of `out`, to be assigned later. */
    declare(out: IRValue): void {
        const { js, flow } = this.f.m;
        const spelling = this.f.spelling(out.id);
        this.push({ kind: 'declare', spelling, type: js ? undefined : flow(out.type) });
    }

    rendered(): Rendered {
        return simplifyValues(this.statements, this.exit.completion.kind === 'delegate');
    }

    text(): string {
        return printStatements(this.rendered());
    }
}

/** Whether the output of `i` is the result of a block that returns it. */
export function returns({ block, exit }: BlockState, i: { out: IRValue }): boolean {
    const { kind } = exit.completion;
    return kind !== 'assign' && kind !== 'discard' && block.result === i.out.id;
}

/** What is left to do after a nested block whose result is this block's own. */
export function crossing({ f, block, exit: { after } }: BlockState): After {
    // Printing an action can count a cast, so the two are printed separately.
    const plain = actions(f, block.cleanup) + after.plain;
    const lens = actions(f, block.cleanup) + after.lens;
    return { ...after, plain, lens };
}

/** Whether nothing is left to do once the result of this block is known. */
export function leavesNothing({ f, block, exit: { after } }: BlockState): boolean {
    return !actions(f, block.cleanup) && !after.plain && !after.lens && !after.prepare;
}

/** Declares `out` for a nested block to assign, if anything uses it, and says how that block ends. */
export function assigned(b: BlockState, out: IRValue): Exit {
    const { f } = b;
    if (out.type.tag !== 'flow' && !f.plan.usedValues.has(out.id))
        return { tail: false, after: nothing, completion: { kind: 'discard' } };
    b.declare(out);
    const completion = { kind: 'assign' as const, target: f.spelling(out.id) };
    return { tail: false, after: nothing, completion };
}
