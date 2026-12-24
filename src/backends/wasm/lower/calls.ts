import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { global, globalSet, load } from '../runtime.ts';
import { call, f64, i32, i64, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { layout, raise, scalarKind, scalarType, table, unit, unsupported } from './module.ts';
import { resolveRawNative, type RawNativeCall } from './natives.ts';
import {
    boxedPointer,
    clean,
    defer,
    lensOf,
    lensValue,
    pointerWord,
    readScalar,
    scalarValue,
    value,
    valueFromPointer,
    type FunctionState,
    type LoweredValue,
} from './state.ts';
import { disposer } from './values.ts';

type CallInstruction = Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>;
type IndirectCall = Extract<CallInstruction, { field: string }>;
type DirectCall = Exclude<CallInstruction, IndirectCall>;

type NativeInstruction = Extract<CallInstruction, { op: 'native' }>;

export function lowerCall(f: FunctionState, i: CallInstruction): LoweredValue {
    if (i.detached) return unsupported('Detached tasks');
    if (i.op === 'native') {
        const raw = lowerNativeInstruction(f, i);
        if (raw) return raw;
    }
    // The jump is the last emitted instruction on its path; the value definition that follows is
    // dead code. Give it a scalar representation matching its layout when it is a scalar, so a
    // scalar join can read it without materializing an address; otherwise keep the old pointer
    // placeholder.
    if (selfTailJump(f, i)) {
        if (scalarKind(f.low, i.out.layout)) {
            const type = scalarType(f.low, i.out.layout);
            return scalarValue(
                i.out.layout,
                type,
                type === 'i64' ? i64(0n) : type === 'f64' ? f64(0) : i32(0),
            );
        }
        return valueFromPointer(f.low, i.out, unit);
    }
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
    return adapters.length
        ? defer(f, lens, (inner) => finishAll(inner, adapters), new Set(adapters))
        : lens;
}

/**
 * Lowers a known native directly when its operation has a raw scalar path, reading any boxed
 * arguments without allocating and returning a raw scalar. A checked failure raises the same
 * error and runs the same unwind/branch as the boxed wrapper. Unsupported layouts, lens
 * arguments and dynamic calls return undefined so the caller keeps the boxed wrapper path.
 */
function lowerNativeInstruction(f: FunctionState, i: NativeInstruction): LoweredValue | undefined {
    const { low, b } = f;
    const wrapper = low.wrapperDefinitions.get(i.wrapper);
    if (!wrapper || wrapper.kind !== 'native') return undefined;
    const argLayouts = i.args.map((id) => f.types.get(id)!),
        raw = resolveRawNative(low, wrapper.definition, argLayouts, i.out.layout);
    if (!raw) return undefined;
    const argValues = i.args.map((id) => value(f, id)),
        values = argValues.map((arg) => readScalar(f, arg, 'native operand'));
    const call: RawNativeCall = {
        low,
        b,
        name: raw.native.name,
        layouts: argLayouts,
        kinds: raw.kinds,
        types: raw.types,
        values,
        result: i.out.layout,
        resultKind: raw.resultKind,
        resultType: raw.resultType,
        pointer: (index) =>
            b.materializeScalar(
                values[index]!,
                raw.types[index]!,
                table(low, disposer(low, argLayouts[index]!)),
            ),
        checked: (condition, error, payload) => {
            const failure = b.into(() => {
                raise(low, b, error, payload());
                emitFailure(f, i, []);
            });
            b.emit(iff(condition, failure));
        },
    };
    return scalarValue(i.out.layout, raw.resultType, raw.raw.run(call));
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
    // Stage every next operand in its own local before updating any parameter, so a permuted
    // argument that reads another parameter's value is safe. Typed loop locals take the raw
    // scalar, reading boxed arguments once; boxed parameters stage a pointer word.
    const staged = tail.parameters.map((parameter, n) => {
        const arg = value(f, i.args[n]!);
        return parameter.kind === 'scalar'
            ? b.save(readScalar(f, arg, 'tail-call argument'), parameter.type)
            : b.save(pointerWord(f, arg, 'tail-call argument'));
    });
    tail.parameters.forEach((parameter, n) => b.emit(set(parameter.local, staged[n]!)));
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
    const failure = f.b.into(() => emitFailure(f, i, adapters));
    f.b.emit(iff(global('error'), failure));
}

/**
 * Runs the error edge after the pending error is set in the `error` global: ends call adapters,
 * runs the unwind cleanups with the error cleared, restores it, then traps or branches to the
 * nearest handler, exactly as after a boxed wrapper call.
 */
function emitFailure(f: FunctionState, i: CallInstruction, adapters: string[]): void {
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

function finishAll(f: FunctionState, lenses: string[]): void {
    for (const id of lenses) f.b.finish(lensOf(value(f, id), 'call adapter').pointer);
}
