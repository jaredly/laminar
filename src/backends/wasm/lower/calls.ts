import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { loadField } from '../layout.ts';
import { call, f64, i32, i64, iff, ins, set, type Instruction as I } from '../syntax.ts';
import {
    layout,
    physicalField,
    raise,
    raises,
    scalarKind,
    scalarType,
    tableIndex,
    unit,
} from './module.ts';
import { resolveRawNative, type RawNativeCall } from './natives.ts';
import { lowerDirectCall } from './direct.ts';
import { genericDirectTokenLens } from './direct-place.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { convertDirectArguments, prepareDirectInvoke } from './direct-call.ts';
import { emitFailure, failureEdge, finishAll } from './failure.ts';
import {
    boxedPointer,
    defer,
    lensValue,
    lensWriteLayout,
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
    const directLowering = lowerDirectCall(f, i);
    if (directLowering) return directLowering;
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
    const direct = i.op === 'invoke' ? prepareDirectInvoke(f, i) : undefined;
    let scalarResult:
        | { readonly type: ReturnType<typeof scalarType>; readonly value: I }
        | undefined;
    let result: I;
    if (direct) {
        if (direct.result.kind === 'scalar') {
            const value = f.b.save(direct.call, direct.result.type);
            scalarResult = { type: direct.result.type, value };
            result = value;
        } else result = f.b.save(direct.call);
    } else {
        const args = i.args.map((v) => {
            const held = value(f, v);
            if (held.kind === 'unit') {
                const token = f.directValues.get(v);
                const lens = token ? genericDirectTokenLens(f, token) : undefined;
                if (lens !== undefined) return lens;
            }
            return pointerWord(f, held, 'call argument');
        });
        result = f.b.save(
            i.field === undefined ? callWrapper(f, i, args) : callIndirect(f, i, args),
        );
    }
    // Lens arguments are ended newest first.
    const lent = i.args.map((v, index) => ({ v, index })).filter(({ v }) => f.lensValues.has(v));
    const adapters = lent.map(({ v }) => v).reverse();
    // An uncaught call reports and aborts, so it traps even when the callee's
    // declared row is empty and has no error ABI to check.
    if (f.low.abis.get(i.abi)!.error || i.uncaught) failureEdge(f, i, adapters);
    const updateLensArg = (arg: string): void => {
        const tuple = f.lensTuples.get(arg);
        if (tuple) {
            tuple.forEach(updateLensArg);
            return;
        }
        const slot = f.lensSlots.get(arg);
        if (!slot || slot.path.length) return;
        const argType = f.types.get(arg);
        if (!argType) return;
        const next = lensWriteLayout(f.low, argType);
        if (next) f.placeTypes.set(slot.place, next);
    };
    i.args.forEach(updateLensArg);
    if (!f.lensValues.has(i.out.id)) {
        finishAll(f, adapters);
        if (scalarResult) return scalarValue(i.out.layout, scalarResult.type, scalarResult.value);
        return valueFromPointer(f.low, i.out, result);
    }
    // A released argument ends as the lens result is returned. The result may still reach the
    // others, so they end when it does.
    const released = i.op === 'invoke' ? (i.released ?? []) : [];
    const ending = (now: boolean) =>
        lent
            .filter(({ index }) => released.includes(index) === now)
            .map(({ v }) => v)
            .reverse();
    finishAll(f, ending(true));
    const lens = lensValue(result);
    const retained = ending(false);
    return retained.length
        ? defer(f, lens, (inner) => finishAll(inner, retained), new Set(retained))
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
                tableIndex(low, disposer(low, argLayouts[index]!)),
            ),
        checked: (condition, error, payload) => {
            if (!raises(low, i.abi, error)) return;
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
 * false unless `selfTailCalls` found that `i` may jump.
 *
 * The arguments are read and
 * materialized at the consuming edge before any parameter is replaced, so an argument that is
 * another parameter's own value is safe to assign last.
 */
function selfTailJump(f: FunctionState, i: CallInstruction): boolean {
    const { b, tail } = f;
    if (!tail || i.op !== 'invoke' || !tail.calls.has(i.out.id)) return false;
    if (tail.direct) {
        const point = b.checkpoint();
        try {
            const args = convertDirectArguments(f, i, tail.direct.plan);
            const staged = tail.direct.locals.map((local, n) => b.save(args[n]!, local.type));
            tail.direct.locals.forEach((local, n) => b.emit(set(local.name, staged[n]!)));
            b.emit(ins('br', [], tail.label));
            return true;
        } catch (error) {
            b.rollback(point);
            if (error instanceof BackendDiagnostic) return false;
            throw error;
        }
    }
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
    const id = f.types.get(callee)!;
    const { fields } = layout(f.low, id);
    const index = fields.findIndex((one) => one.name === field);
    return loadField(
        physicalField(f.low, id, index),
        boxedPointer(value(f, callee), `callable member ${field}`),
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
