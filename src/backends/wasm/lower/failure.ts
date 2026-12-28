import type { UnwindStep } from '@/src/typed-ir/typed-ir.ts';
import { global, globalSet } from '../runtime.ts';
import { get, i32, iff, ins, set } from '../syntax.ts';
import { extractFailureCleanup, registerFailureSite } from './failure-outline.ts';
import { clean, lensOf, value, type FunctionState } from './state.ts';

/** A call that may raise a checked error, with its unwind obligations. */
export type FailureInstruction = {
    readonly uncaught?: true;
    readonly unwind?: readonly UnwindStep[];
};

/** The branch taken when the call left an error: unwind, then trap or go to the handler. */
export function failureEdge(f: FunctionState, i: FailureInstruction, adapters: string[]): void {
    const failure = f.b.into(() => emitFailure(f, i, adapters));
    // A failure with nothing to clean up is just the checked branch; keep the pending payload in
    // the error global for the handler to read.
    if (failure.length === 1 && failure[0]!.op === 'br')
        f.b.emit(ins('br_if', [global('error')], failure[0]!.immediate));
    else f.b.emit(iff(global('error'), failure));
}

/**
 * Runs the error edge after the pending error is set in the `error` global: ends call adapters,
 * runs the unwind cleanups with the error cleared, restores it, then traps or branches to the
 * nearest handler, exactly as after a boxed wrapper call.
 *
 * When there is no cleanup to run, the payload stays in the global and the edge is only the
 * branch or trap. Cleanup sequences made of pointer operations are registered for cold outlining
 * in finishModule; the caller's branch or trap always stays here.
 */
export function emitFailure(f: FunctionState, i: FailureInstruction, adapters: string[]): void {
    const { b } = f;
    // Cleanups are user code, so none may run with this error pending.
    const cleanup = b.into(() => {
        finishAll(f, adapters);
        clean(f, i.unwind ?? []);
    });
    if (!cleanup.length) {
        if (i.uncaught) b.trap(4);
        else b.emit(ins('br', [], f.handler));
        return;
    }
    const pending = f.pendingErrorLocal();
    const saving = set(pending, global('error'));
    const branch = i.uncaught ? trapInstructions(4) : [ins('br', [], f.handler)];
    b.emit(saving);
    b.emit(globalSet('error', i32(0)));
    for (const one of cleanup) b.emit(one);
    b.emit(globalSet('error', get(pending)));
    for (const one of branch) b.emit(one);
    const ops = extractFailureCleanup(cleanup);
    if (ops)
        registerFailureSite(saving, {
            cleanup: ops,
            branchKey: i.uncaught ? 'uncaught' : 'checked',
            spanLength: 2 + cleanup.length + 1 + branch.length,
            branch,
        });
}

const trapInstructions = (code: number) => [ins('call', [i32(code)], 'trap'), ins('unreachable')];

export function finishAll(f: FunctionState, lenses: string[]): void {
    for (const id of lenses) {
        // A proven direct access has no descriptor and its adapters are no-op reborrows.
        if (f.directValues.has(id)) continue;
        const lens = lensOf(value(f, id), 'call adapter');
        if (lens.noFinish) continue;
        f.b.finish(lens.pointer);
    }
}
