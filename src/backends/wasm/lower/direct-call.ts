import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { loadField } from '../layout.ts';
import { call, i32, type Instruction as I } from '../syntax.ts';
import type { DirectCodePlan, DirectParamForm, DirectResultForm } from './direct-abi.ts';
import {
    directPointerPlace,
    recordBodyPointer,
    directScalarStoragePlace,
    directStorageAddressPlace,
    readDirectPlaceScalar,
} from './direct-place.ts';
import {
    compositeLensLayout,
    layout,
    physicalField,
    sameLayout,
    scalarRead,
    unsupported,
} from './module.ts';
import { endpoint } from './patterns.ts';
import { boxedPointer, pointerWord, readScalar, value, type FunctionState } from './state.ts';

export type DirectInvoke = {
    readonly call: I;
    readonly result: DirectResultForm;
    readonly codeId: string;
};

const unavailable = (): never => unsupported('Direct call argument is not directly representable');

function memberField(f: FunctionState, callee: string, field: string): I {
    const id = f.types.get(callee)!;
    const { fields } = layout(f.low, id);
    const index = fields.findIndex((one) => one.name === field);
    return loadField(
        physicalField(f.low, id, index),
        boxedPointer(value(f, callee), `callable member ${field}`),
    );
}

function descriptorPointer(f: FunctionState, argId: string, valueLayout: string): I | undefined {
    const { low } = f;
    const argLayout = f.types.get(argId);
    if (!argLayout) return undefined;
    if (!sameLayout(low, endpoint(low, argLayout), valueLayout)) return undefined;
    if (compositeLensLayout(low, argLayout)) return undefined;
    const held = value(f, argId);
    if (held.kind !== 'lens') return undefined;
    return recordBodyPointer(f, valueLayout, call('lens_get', held.pointer));
}

function scalarFromLensDescriptor(
    f: FunctionState,
    argId: string,
    valueLayout: string,
): I | undefined {
    const { low, b } = f;
    const argLayout = f.types.get(argId);
    if (!argLayout) return undefined;
    if (!sameLayout(low, endpoint(low, argLayout), valueLayout)) return undefined;
    if (compositeLensLayout(low, argLayout)) return undefined;
    const held = value(f, argId);
    if (held.kind !== 'lens') return undefined;
    const pointer = b.save(call('lens_get', held.pointer));
    return scalarRead(low, valueLayout, pointer);
}

function scalarValueArg(
    f: FunctionState,
    argId: string,
    form: Extract<DirectParamForm, { kind: 'scalar' | 'scalar-value' }>,
): I {
    const token = f.directValues.get(argId);
    if (token) {
        if (
            !sameLayout(
                f.low,
                token.layout,
                form.kind === 'scalar' ? form.layout : form.valueLayout,
            )
        )
            unavailable();
        const valueLayout = form.kind === 'scalar' ? form.layout : form.valueLayout;
        const read = readDirectPlaceScalar(f, token, valueLayout);
        return readScalar(f, read, 'direct scalar argument');
    }
    if (form.kind === 'scalar-value') {
        const fromLens = scalarFromLensDescriptor(f, argId, form.valueLayout);
        if (fromLens !== undefined) return fromLens;
        const held = value(f, argId);
        if (
            (held.kind === 'scalar' || held.kind === 'boxed') &&
            sameLayout(f.low, held.layout, form.valueLayout)
        )
            return readScalar(f, held, 'direct scalar argument');
        return unavailable();
    }
    const held = value(f, argId);
    const heldLayout = f.types.get(argId);
    if (!heldLayout || !sameLayout(f.low, heldLayout, form.layout)) return unavailable();
    if (held.kind !== 'scalar' && held.kind !== 'boxed') return unavailable();
    return readScalar(f, held, 'direct scalar argument');
}

function pointerArg(
    f: FunctionState,
    argId: string,
    form: Extract<DirectParamForm, { kind: 'pointer' }>,
): I {
    if (!form.lens) {
        const held = value(f, argId);
        const heldLayout = f.types.get(argId);
        if (!heldLayout || !sameLayout(f.low, heldLayout, form.valueLayout)) return unavailable();
        if (held.kind === 'lens' || held.kind === 'scalar') return unavailable();
        return pointerWord(f, held, 'direct call argument');
    }
    const token = f.directValues.get(argId);
    if (token) {
        const pointer = directPointerPlace(f, token, form.valueLayout);
        if (pointer !== undefined) return pointer;
    }
    const fromLens = descriptorPointer(f, argId, form.valueLayout);
    if (fromLens !== undefined) return fromLens;
    return unavailable();
}

function storageArg(
    f: FunctionState,
    argId: string,
    form: Extract<DirectParamForm, { kind: 'storage' }>,
): I {
    const token = f.directValues.get(argId);
    if (!token) return unavailable();
    const address = directStorageAddressPlace(f, token, form.valueLayout);
    if (address !== undefined) return address;
    return unavailable();
}

function scalarStorageArgs(
    f: FunctionState,
    argId: string,
    form: Extract<DirectParamForm, { kind: 'scalar-storage' }>,
): I[] {
    const token = f.directValues.get(argId);
    if (!token) return unavailable();
    const storage = directScalarStoragePlace(f, token, form.valueLayout);
    if (!storage) return unavailable();
    return [storage.address, storage.wordSlot];
}

function boxedArg(
    f: FunctionState,
    argId: string,
    form: Extract<DirectParamForm, { kind: 'boxed' }>,
): I {
    if (form.lens) {
        if (f.directValues.has(argId)) return unavailable();
        const held = value(f, argId);
        if (held.kind !== 'lens') return unavailable();
        return f.b.save(held.pointer);
    }
    return pointerWord(f, value(f, argId), 'direct call argument');
}

function convertArg(f: FunctionState, argId: string, form: DirectParamForm): I[] {
    switch (form.kind) {
        case 'scalar':
        case 'scalar-value':
            return [scalarValueArg(f, argId, form)];
        case 'pointer':
            return [pointerArg(f, argId, form)];
        case 'storage':
            return [storageArg(f, argId, form)];
        case 'scalar-storage':
            return scalarStorageArgs(f, argId, form);
        case 'boxed':
            return [boxedArg(f, argId, form)];
    }
}

/** Converts all arguments for one direct invoke, including the environment pointer. */
export function convertDirectArguments(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'invoke' }>,
    plan: DirectCodePlan,
): I[] {
    if (i.args.length !== plan.params.length) return unavailable();
    const env: I = plan.hasCaptures ? memberField(f, i.callee, 'environment') : i32(0);
    const args: I[] = [env];
    for (const [index, form] of plan.params.entries()) {
        const argId = i.args[index]!;
        args.push(...convertArg(f, argId, form));
    }
    return args;
}

/**
 * Binds one direct invoke to the callee's private direct variant when its arguments can be
 * represented directly. Arguments are emitted after a checkpoint, so an escaping place or value
 * rolls back without changing the body and the boxed wrapper remains the fallback.
 */
export function prepareDirectInvoke(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'invoke' }>,
): DirectInvoke | undefined {
    if (i.field !== undefined) return undefined;
    if (!f.directCalls.has(i.out.id)) return undefined;
    const wrapper = i.wrapper ? f.low.wrapperDefinitions.get(i.wrapper) : undefined;
    if (!wrapper || wrapper.kind !== 'invoke') return undefined;
    const plan: DirectCodePlan | undefined = f.low.directPlans.get(wrapper.code);
    if (!plan) return undefined;
    if (i.args.length !== plan.params.length) return undefined;
    const point = f.b.checkpoint();
    try {
        const args = convertDirectArguments(f, i, plan);
        const name = `${f.low.codes.get(wrapper.code)!}_direct`;
        return { call: call(name, ...args), result: plan.result, codeId: wrapper.code };
    } catch (error) {
        f.b.rollback(point);
        if (error instanceof BackendDiagnostic) return undefined;
        throw error;
    }
}
