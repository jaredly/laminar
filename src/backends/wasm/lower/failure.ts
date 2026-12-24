import type { UnwindStep } from '@/src/typed-ir/typed-ir.ts';
import { global, globalSet } from '../runtime.ts';
import { i32, iff, ins } from '../syntax.ts';
import { clean, lensOf, value, type FunctionState } from './state.ts';

/** A call that may raise a checked error, with its unwind obligations. */
export type FailureInstruction = {
    readonly uncaught?: true;
    readonly unwind?: readonly UnwindStep[];
};

/** The branch taken when the call left an error: unwind, then trap or go to the handler. */
export function failureEdge(f: FunctionState, i: FailureInstruction, adapters: string[]): void {
    const failure = f.b.into(() => emitFailure(f, i, adapters));
    f.b.emit(iff(global('error'), failure));
}

/**
 * Runs the error edge after the pending error is set in the `error` global: ends call adapters,
 * runs the unwind cleanups with the error cleared, restores it, then traps or branches to the
 * nearest handler, exactly as after a boxed wrapper call.
 */
export function emitFailure(f: FunctionState, i: FailureInstruction, adapters: string[]): void {
    const { b } = f;
    // Cleanups are user code, so none may run with this error pending.
    const pending = b.save(global('error'));
    b.emit(globalSet('error', i32(0)));
    finishAll(f, adapters);
    clean(f, i.unwind ?? []);
    b.emit(globalSet('error', pending));
    if (i.uncaught) b.trap(4);
    else b.emit(ins('br', [], f.handler));
}

export function finishAll(f: FunctionState, lenses: string[]): void {
    for (const id of lenses) {
        // A proven direct access has no descriptor and its adapters are no-op reborrows.
        if (f.directValues.has(id)) continue;
        const lens = lensOf(value(f, id), 'call adapter');
        if (lens.noFinish) continue;
        f.b.finish(lens.pointer);
    }
}
