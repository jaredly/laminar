import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { global, globalSet, load } from '../runtime.ts';
import { call, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { layout, unit, unsupported } from './module.ts';
import {
    boxedPointer,
    clean,
    defer,
    lensOf,
    lensValue,
    pointerWord,
    value,
    valueFromPointer,
    type FunctionState,
    type LoweredValue,
} from './state.ts';

type CallInstruction = Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>;
type IndirectCall = Extract<CallInstruction, { field: string }>;
type DirectCall = Exclude<CallInstruction, IndirectCall>;

export function lowerCall(f: FunctionState, i: CallInstruction): LoweredValue {
    if (i.detached) return unsupported('Detached tasks');
    // The jump is the last emitted instruction on its path; the value definition that follows is
    // dead code. Give it the output representation the old pointer path had so the binary stays
    // identical without letting a raw scalar reach the header path.
    if (selfTailJump(f, i)) return valueFromPointer(f.low, i.out, unit);
    const args = i.args.map((v) => pointerWord(f, value(f, v), 'call argument'));
    const result = f.b.save(
        i.field === undefined ? callWrapper(f, i, args) : callIndirect(f, i, args),
    );
    // Lens arguments are ended newest first.
    const adapters = i.args.filter((v) => f.lensValues.has(v)).reverse();
    // An uncaught call reports and aborts, so it traps even when the callee's
    // declared row is empty and has no error ABI to check.
    if (f.low.abis.get(i.abi)!.error || i.uncaught) failureEdge(f, i, adapters);
    if (!f.lensValues.has(i.out.id)) {
        finishAll(f, adapters);
        return valueFromPointer(f.low, i.out, result);
    }
    const lens = lensValue(result);
    // A lens result may still reach its arguments, so they end when it does.
    return adapters.length ? defer(f, lens, (inner) => finishAll(inner, adapters)) : lens;
}

/**
 * Turns a self tail call into a jump to the loop head, so the frame is reused rather than grown:
 * reassigns each parameter local to the call's argument, then branches. Emits nothing and returns
 * false unless `i` is a direct invoke of the enclosing code, in tail position, with arguments the
 * loop can take.
 *
 * A pass of the loop reuses the frame, so a call may not be given anything that points into
 * it or that it must keep alive past the jump; those stay calls. The arguments are read and
 * materialized at the consuming edge before any parameter is replaced, so an argument that is
 * another parameter's own value is safe to assign last.
 */
function selfTailJump(f: FunctionState, i: CallInstruction): boolean {
    const { b, tail } = f;
    if (!tail || i.op !== 'invoke' || i.out.id !== tail.call) return false;
    if (i.args.length !== tail.parameters.length) return false;
    // The arguments are evaluated into their own storage before the jump replaces any
    // parameter, so a plain value is safe to pass along.
    const args = i.args.map((v) => pointerWord(f, value(f, v), 'tail-call argument'));
    tail.parameters.forEach((p, n) => b.emit(set(p, args[n]!)));
    b.emit(ins('br', [], tail.label));
    return true;
}

/** Reads a field of the callable record in the value `callee`. */
function member(f: FunctionState, callee: string, field: string): I {
    const { fields } = layout(f.low, f.types.get(callee)!);
    return load(
        boxedPointer(value(f, callee), `callable member ${field}`),
        fields.findIndex((one) => one.name === field) * 4,
    );
}

function callIndirect(f: FunctionState, i: IndirectCall, args: I[]): I {
    const env = member(f, i.callee, 'environment'),
        entry = member(f, i.callee, i.field);
    return ins('call_indirect', [env, ...args, entry], args.length + 1);
}

function callWrapper(f: FunctionState, i: DirectCall, args: I[]): I {
    const wrapper = f.low.wrapperDefinitions.get(i.wrapper)!;
    const env = i.op === 'invoke' ? member(f, i.callee, 'environment') : i32(0);
    return call(f.low.wrappers.get(wrapper.id)!, env, ...args);
}

/** The branch taken when the call left an error: unwind, then trap or go to the handler. */
function failureEdge(f: FunctionState, i: CallInstruction, adapters: string[]): void {
    const { b } = f;
    const failure = b.into(() => {
        // Cleanups are user code, so none may run with this error pending.
        const pending = b.save(global('error'));
        b.emit(globalSet('error', i32(0)));
        finishAll(f, adapters);
        clean(f, i.unwind ?? []);
        b.emit(globalSet('error', pending));
        if (i.uncaught) b.trap(4);
        else b.emit(ins('br', [], f.handler));
    });
    b.emit(iff(global('error'), failure));
}

function finishAll(f: FunctionState, lenses: string[]): void {
    for (const id of lenses) f.b.finish(lensOf(value(f, id), 'call adapter').pointer);
}
