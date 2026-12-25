import type {
    ConcreteBlock,
    ConcreteCode,
    ConcreteInstruction,
} from '@/src/concrete-ir/concrete-ir.ts';
import type { Cleanup, UnwindStep } from '@/src/typed-ir/typed-ir.ts';
import type { WasmLowering } from './module.ts';

/**
 * The output ids of the self calls that can become jumps to the head of a loop around the body.
 *
 * A jump never comes back, so whatever is due after the call is skipped. A call in tail position
 * may therefore jump only when skipping that cannot be observed:
 *
 * - no pending cleanup ends a lens that has something to restore;
 * - no lens argument has something to restore, since a call ends its lens arguments afterwards;
 * - no enclosing `try` may have to catch the call's error.
 *
 * Only ending a lens runs program code. A skipped drop is never observed: a value that holds an
 * owned lens is linear, so it is consumed rather than dropped, and a drop frees no storage here.
 */
export function selfTailCalls(low: WasmLowering, c: ConcreteCode): Set<string> {
    const jumps = new Set<string>();
    if (c.captures.length) return jumps;
    /**
     * Lens values, and the loans and places that hold them, which may run a restoration when they
     * end. Everything else is a borrow, an owned slot, or a parameter. A parameter's restoration is
     * not lost by a jump, because the caller ends every lens it passed.
     */
    const restoring = {
        values: new Set<string>(),
        loans: new Set<string>(),
        places: new Set<string>(),
    };
    const observable = (step: Cleanup | UnwindStep): boolean =>
        step.kind === 'release'
            ? restoring.loans.has(step.loan)
            : step.kind === 'end'
              ? restoring.places.has(step.slot.place)
              : step.kind === 'discard' && restoring.values.has(step.value);

    const callsItself = (i: ConcreteInstruction): boolean => {
        if (i.op !== 'invoke' || i.field !== undefined || i.detached) return false;
        const wrapper = low.wrapperDefinitions.get(i.wrapper);
        return (
            wrapper?.kind === 'invoke' &&
            wrapper.code === c.id &&
            i.args.length === c.parameters.length
        );
    };
    const isUnit = (layout: string) => low.layouts.get(layout)?.kind === 'unit';

    /** Whether ending the lens that `i` produces may run a restoration. */
    const restores = (i: ConcreteInstruction): boolean => {
        switch (i.op) {
            case 'acquire':
                return false;
            case 'give':
                return 'loan' in i.from
                    ? restoring.loans.has(i.from.loan)
                    : restoring.places.has(i.from.place);
            case 'lens-tuple':
            case 'lens-construct':
                return i.items.some((item) => restoring.values.has(item));
            case 'scope':
                return restoring.values.has(i.body.result) || i.body.cleanup.some(observable);
            default:
                return true;
        }
    };
    /**
     * Visits a block in order. `after` is given when the block is in tail position, and lists the
     * cleanups due between its end and the function's return. `caught` is set inside a `try` body.
     */
    const walk = (block: ConcreteBlock, after: Cleanup[] | undefined, caught: boolean): void => {
        for (const i of block.instructions) {
            if (i.op === 'bind' || i.op === 'trap') continue;
            if (i.op === 'borrow') {
                if (!restoring.values.has(i.lens)) continue;
                restoring.loans.add(i.loan);
                const loan = low.loans.get(i.loan);
                if (loan?.owners) restoring.places.add(loan.place);
                continue;
            }
            // The last instruction is in tail position when the block returns its value. One unit
            // value is as good as another.
            const returned =
                i.out.id === block.result || (isUnit(i.out.layout) && isUnit(block.layout));
            const rest =
                after && returned && i === block.instructions.at(-1)
                    ? [...block.cleanup, ...after]
                    : undefined;
            if (i.op === 'scope') walk(i.body, rest, caught);
            else if (i.op === 'case' || i.op === 'case-focus')
                for (const arm of i.cases)
                    walk(arm.body, rest && [...(arm.restored ?? []), ...rest], caught);
            else if (i.op === 'try') {
                walk(i.body, rest, true);
                walk(i.handler, rest, caught);
            } else if (i.op === 'invoke' && rest && callsItself(i)) {
                const throws = low.abis.get(i.abi)!.error || i.uncaught;
                if (
                    !(caught && throws) &&
                    !i.args.some((arg) => restoring.values.has(arg)) &&
                    ![...rest, ...(i.unwind ?? [])].some(observable)
                )
                    jumps.add(i.out.id);
            }
            if (i.out.type.tag === 'flow' && restores(i)) restoring.values.add(i.out.id);
        }
    };
    walk(c.body, [], false);
    return jumps;
}
