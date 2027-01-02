import { loopElements, loopSource } from '@/src/backend/lowering-frame.ts';
import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteCode,
    type ConcreteInstruction,
    type ConcreteWrapper,
} from '@/src/concrete-ir/concrete-ir.ts';
import {
    armPatterns,
    positions,
    type Cleanup,
    type IRPattern,
    type SlotRef,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import {
    children,
    element,
    layout,
    literalScalar,
    compositeLensLayout,
    sameLayout,
    scalarKind,
    type WasmLowering,
} from './module.ts';
import { directAggregateLayout, type DirectCodePlan, type DirectParamForm } from './direct-abi.ts';
import { placeFieldSteps } from './direct-place.ts';
import { endpoint } from './patterns.ts';
import { resolveNative } from './natives.ts';
import { eligibleScalarPlaces } from './places.ts';
import type { DirectIndexPlan } from './state.ts';
import {
    baseElementPlans,
    inlineRecordPlanForLayout,
    planForElement,
    vectorPlan,
    type StorageField,
    type StoragePlan,
} from './storage.ts';

type CallInstruction = Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>;
type ScalarReadInstruction = Extract<ConcreteInstruction, { op: 'scalar-read' | 'copy-read' }>;
type SwapInstruction = Extract<ConcreteInstruction, { op: 'swap' }>;
type AcquireInstruction = Extract<ConcreteInstruction, { op: 'acquire' }>;
type BorrowInstruction = Extract<ConcreteInstruction, { op: 'borrow' }>;
type MoveInstruction = Extract<ConcreteInstruction, { op: 'move' }>;

export type LayoutLookup = (id: string) => string | undefined;

export type ScalarLensReader = {
    readonly code: ConcreteCode;
    readonly paramPlace: string;
    readonly readPath: number[];
    readonly readLayout: string;
    readonly paramReadLayout: string;
};

const codeMaps = new WeakMap<WasmLowering, Map<string, ConcreteCode>>();
const codeById = (low: WasmLowering): Map<string, ConcreteCode> => {
    let map = codeMaps.get(low);
    if (!map) {
        map = new Map(low.program.code.map((c) => [c.id, c]));
        codeMaps.set(low, map);
    }
    return map;
};

const readerCache = new WeakMap<ConcreteCode, ScalarLensReader | null>();

/** Recognizes a small reader that returns one static scalar projection of a lens parameter. */
export function scalarLensReaderOf(
    low: WasmLowering,
    code: ConcreteCode,
): ScalarLensReader | undefined {
    const cached = readerCache.get(code);
    if (cached !== undefined) return cached ?? undefined;
    let found: ScalarLensReader | undefined;
    if (
        code.captures.length === 0 &&
        code.parameters.length === 1 &&
        code.parameters[0]!.lensPlace &&
        layout(low, code.parameters[0]!.layout).origin.kind === 'lens'
    ) {
        const parameter = code.parameters[0]!;
        const paramPlace = parameter.lensPlace!;
        const cleanupOnlyRestored = (steps: readonly Cleanup[]): boolean =>
            steps.every((step) => step.kind === 'restored' && step.slot.place === paramPlace);
        const singleRead = (block: ConcreteBlock): ScalarReadInstruction | undefined => {
            if (block.instructions.length !== 1) return undefined;
            if (!cleanupOnlyRestored(block.cleanup)) return undefined;
            const one = block.instructions[0]!;
            if (one.op === 'scope') return singleRead(one.body);
            if (one.op !== 'scalar-read' && one.op !== 'copy-read') return undefined;
            if (one.slot.place !== paramPlace) return undefined;
            return one;
        };
        const read = singleRead(code.body);
        if (read && cleanupOnlyRestored(code.body.cleanup)) {
            const path = positions(read.slot.path);
            const paramReadLayout = endpoint(low, parameter.layout);
            const mapped = staticPath(low, paramReadLayout, path);
            if (
                mapped &&
                sameLayout(low, mapped.layout, read.out.layout) &&
                sameLayout(low, read.out.layout, code.body.layout) &&
                scalarKind(low, mapped.layout) !== undefined
            )
                found = {
                    code,
                    paramPlace,
                    readPath: path,
                    readLayout: read.out.layout,
                    paramReadLayout,
                };
        }
    }
    readerCache.set(code, found ?? null);
    return found;
}

/**
 * A small reader that indexes a vector lens at an Int parameter and returns one scalar field of
 * the inline element (AVL's key/left/right and the guarded height reader). Inlining it at direct
 * call sites lets the caller read the field without boxing a result or argument per call.
 */
export type VectorFieldReader = {
    readonly code: ConcreteCode;
    readonly fieldIndex: number;
    readonly field: StorageField;
    readonly plan: StoragePlan;
    readonly indexLayout: string;
    readonly vectorLayout: string;
    readonly guard?: { readonly threshold: bigint; readonly value: bigint };
};

const vectorReaderCache = new WeakMap<ConcreteCode, VectorFieldReader | null>();

function readFieldBlock(
    low: WasmLowering,
    block: ConcreteBlock,
    lensPlace: string,
    indexPlace: string,
): number | undefined {
    const ins = block.instructions;
    if (ins.length !== 4) return undefined;
    const [acquire, indexRead, indexCall, scope] = ins;
    if (
        acquire!.op !== 'acquire' ||
        acquire!.slot.path.length !== 0 ||
        acquire!.slot.place !== lensPlace
    )
        return undefined;
    if (
        (indexRead!.op !== 'scalar-read' && indexRead!.op !== 'copy-read') ||
        indexRead!.slot.place !== indexPlace ||
        indexRead!.slot.path.length !== 0
    )
        return undefined;
    if (
        indexCall!.op !== 'native' ||
        nativeCallName(low, indexCall) !== '[]' ||
        indexCall.args.length !== 2 ||
        indexCall.args[0] !== indexRead.out.id ||
        indexCall.args[1] !== acquire.out.id
    )
        return undefined;
    if (scope!.op !== 'scope' || block.result !== scope.out.id) return undefined;
    const nested = scope.body;
    if (nested.instructions.length !== 2) return undefined;
    const [borrow, read] = nested.instructions;
    if (borrow!.op !== 'borrow' || borrow!.lens !== indexCall.out.id) return undefined;
    const loan = low.loans.get(borrow.loan);
    if (!loan) return undefined;
    if (
        (read!.op !== 'scalar-read' && read!.op !== 'copy-read') ||
        read!.slot.place !== loan.place ||
        read!.slot.permit !== borrow.loan ||
        nested.result !== read.out.id
    )
        return undefined;
    if (!nested.cleanup.every((step) => step.kind === 'release' && step.loan === borrow.loan))
        return undefined;
    const path = positions(read.slot.path);
    if (path.length !== 1) return undefined;
    const n = Number(path[0]);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
}

export function vectorFieldReaderOf(
    low: WasmLowering,
    code: ConcreteCode,
): VectorFieldReader | undefined {
    const cached = vectorReaderCache.get(code);
    if (cached !== undefined) return cached ?? undefined;
    let found: VectorFieldReader | undefined;
    if (code.captures.length === 0 && code.parameters.length === 2) {
        const [index, lens] = code.parameters;
        const lensParam = lens?.lensPlace;
        const indexPlace = index?.pattern.kind === 'bind' ? index.pattern.slot.place : undefined;
        if (
            index &&
            !index.lensPlace &&
            indexPlace !== undefined &&
            index.pattern.kind === 'bind' &&
            index.pattern.slot.path.length === 0 &&
            scalarKind(low, index.layout) === 'i64' &&
            lensParam &&
            layout(low, lens.layout).origin.kind === 'lens'
        ) {
            const vectorLayout = endpoint(low, lens.layout);
            if (layout(low, vectorLayout).kind === 'vector') {
                const plan = vectorPlan(low, vectorLayout);
                const fieldFor = (n: number) => plan?.fields[n];
                const finish = (fieldIndex: number, guard?: VectorFieldReader['guard']) => {
                    const field = fieldFor(fieldIndex);
                    if (
                        !plan ||
                        !field ||
                        !sameLayout(low, field.layout, code.body.layout) ||
                        scalarKind(low, field.layout) === undefined
                    )
                        return undefined;
                    return {
                        code,
                        fieldIndex,
                        field,
                        plan,
                        indexLayout: index.layout,
                        vectorLayout,
                        ...(guard ? { guard } : {}),
                    } satisfies VectorFieldReader;
                };
                const simple = readFieldBlock(low, code.body, lensParam, indexPlace);
                if (simple !== undefined) found = finish(simple);
                else {
                    const ins = code.body.instructions;
                    if (ins.length === 4) {
                        const [indexRead, zeroConst, compare, select] = ins;
                        const indexOut = 'out' in indexRead! ? indexRead!.out!.id : undefined;
                        const zeroOut =
                            zeroConst?.op === 'constant' ? zeroConst.out?.id : undefined;
                        const isIndexRead =
                            (indexRead!.op === 'scalar-read' || indexRead!.op === 'copy-read') &&
                            indexRead!.slot.place === indexPlace &&
                            indexRead!.slot.path.length === 0;
                        const isCompare =
                            compare!.op === 'native' &&
                            nativeCallName(low, compare) === '<' &&
                            compare.args.length === 2 &&
                            compare.args[0] === indexOut &&
                            compare.args[1] === zeroOut;
                        if (
                            isIndexRead &&
                            zeroConst!.op === 'constant' &&
                            isCompare &&
                            select!.op === 'case' &&
                            compare.op === 'native' &&
                            select.value === compare.out.id &&
                            code.body.result === select.out.id &&
                            select.cases.length === 2
                        ) {
                            const threshold = literalScalar(low, index.layout, zeroConst.value);
                            const trueArm = select.cases.find(
                                (arm) =>
                                    arm.pattern.kind === 'literal' && arm.pattern.value === true,
                            );
                            const falseArm = select.cases.find(
                                (arm) =>
                                    arm.pattern.kind === 'literal' && arm.pattern.value === false,
                            );
                            const trueConst = trueArm?.body.instructions[0];
                            const trueValue =
                                trueArm &&
                                trueConst?.op === 'constant' &&
                                trueArm.body.instructions.length === 1
                                    ? literalScalar(low, code.body.layout, trueConst.value)
                                    : undefined;
                            const fieldIndex = falseArm
                                ? readFieldBlock(low, falseArm.body, lensParam, indexPlace)
                                : undefined;
                            if (
                                threshold &&
                                trueValue &&
                                fieldIndex !== undefined &&
                                threshold.type === 'i64' &&
                                trueValue.type === 'i64'
                            )
                                found = finish(fieldIndex, {
                                    threshold: threshold.value.immediate as bigint,
                                    value: trueValue.value.immediate as bigint,
                                });
                        }
                    }
                }
            }
        }
    }
    vectorReaderCache.set(code, found ?? null);
    return found;
}

/** Whether a call invokes a recognized vector-field reader. */
export function vectorFieldReaderCall(
    low: WasmLowering,
    i: CallInstruction,
    layoutOf?: LayoutLookup,
): VectorFieldReader | undefined {
    if (i.op !== 'invoke' || i.args.length !== 2) return undefined;
    const code = invokedCode(low, i);
    if (!code) return undefined;
    const reader = vectorFieldReaderOf(low, code);
    if (!reader) return undefined;
    if (!sameLayout(low, i.out.layout, reader.field.layout)) return undefined;
    if (layoutOf) {
        const indexLayout = layoutOf(i.args[0]!),
            lensLayout = layoutOf(i.args[1]!);
        if (
            !indexLayout ||
            scalarKind(low, indexLayout) !== 'i64' ||
            !lensLayout ||
            layout(low, lensLayout).origin.kind !== 'lens' ||
            compositeLensLayout(low, lensLayout) ||
            !sameLayout(low, endpoint(low, lensLayout), reader.vectorLayout)
        )
            return undefined;
    }
    return reader;
}

/** The concrete code a direct `invoke` wrapper calls, if the wrapper names one. */
export function invokedCode(low: WasmLowering, i: CallInstruction): ConcreteCode | undefined {
    if (i.op !== 'invoke') return undefined;
    const wrapper = callWrapperOf(low, i);
    if (!wrapper || wrapper.kind !== 'invoke') return undefined;
    return codeById(low).get(wrapper.code);
}

/** Whether a call invokes a recognized scalar lens reader with its lens argument at `index`. */
export function scalarReaderCall(
    low: WasmLowering,
    i: CallInstruction,
    argIndex: number,
    layoutOf?: LayoutLookup,
): ScalarLensReader | undefined {
    const code = invokedCode(low, i);
    if (!code || argIndex !== 0 || i.args.length !== 1) return undefined;
    if (low.abis.get(i.abi)?.error || i.uncaught) return undefined;
    const reader = scalarLensReaderOf(low, code);
    if (!reader) return undefined;
    if (!sameLayout(low, i.out.layout, reader.readLayout)) return undefined;
    if (layoutOf) {
        const argLayout = layoutOf(i.args[0]!);
        if (!argLayout || layout(low, argLayout).origin.kind !== 'lens') return undefined;
        if (compositeLensLayout(low, argLayout)) return undefined;
        if (!sameLayout(low, endpoint(low, argLayout), reader.paramReadLayout)) return undefined;
    }
    return reader;
}

export { sameLayout } from './module.ts';

/** Whether a layout is a plain data aggregate (not a lens, callable or opaque environment). */
function dataShape(low: WasmLowering, id: string): boolean {
    const origin = layout(low, id).origin;
    return origin.kind === 'data' || origin.kind === 'aggregate';
}

/**
 * The physical word offsets for a static path through fixed records and one-case unions.
 * Returns undefined for an unknown shape, a changing layout or a path that leaves the shape.
 */
export function staticPath(
    low: WasmLowering,
    startLayout: string,
    path: readonly unknown[],
): { offsets: number[]; layout: string } | undefined {
    const shape = placeFieldSteps(low, startLayout, path);
    if (!shape) return undefined;
    const offsets: number[] = [];
    for (const step of shape.steps) {
        if (step.kind === 'field') offsets.push(step.offset);
        else offsets.push(step.field.offset);
    }
    return { offsets, layout: shape.layout };
}

export function callWrapperOf(low: WasmLowering, i: CallInstruction): ConcreteWrapper | undefined {
    const wrapper = 'wrapper' in i ? i.wrapper : undefined;
    return wrapper ? low.wrapperDefinitions.get(wrapper) : undefined;
}

/** The canonical native name of a direct native wrapper call, if it is one. */
export function nativeCallName(low: WasmLowering, i: CallInstruction): string | undefined {
    const wrapper = callWrapperOf(low, i);
    if (!wrapper || wrapper.kind !== 'native') return undefined;
    return resolveNative(low, wrapper.definition).name;
}

function lensVector(low: WasmLowering, lensLayout: string): string | undefined {
    if (layout(low, lensLayout).origin.kind !== 'lens') return undefined;
    const read = endpoint(low, lensLayout);
    if (layout(low, read).kind !== 'vector' || !dataShape(low, read)) return undefined;
    return read;
}

export function directSizeCall(
    low: WasmLowering,
    i: CallInstruction,
    layoutOf: LayoutLookup,
): boolean {
    if (nativeCallName(low, i) !== 'size') return false;
    if (i.args.length !== 1) return false;
    if (low.abis.get(i.abi)?.error || i.uncaught) return false;
    const out = layoutOf(i.out.id),
        arg = layoutOf(i.args[0]!);
    if (!out || !arg) return false;
    if (layout(low, out).kind !== 'i64') return false;
    return lensVector(low, arg) !== undefined;
}

export function directSwapElementsCall(
    low: WasmLowering,
    i: CallInstruction,
    layoutOf: LayoutLookup,
): boolean {
    if (nativeCallName(low, i) !== 'swapElements') return false;
    if (i.args.length !== 3) return false;
    const out = layoutOf(i.out.id),
        vectorLens = layoutOf(i.args[0]!),
        first = layoutOf(i.args[1]!),
        second = layoutOf(i.args[2]!);
    if (!out || !first || !second || !vectorLens) return false;
    if (layout(low, out).kind !== 'unit') return false;
    if (layout(low, first).kind !== 'i64' || layout(low, second).kind !== 'i64') return false;
    const vector = lensVector(low, vectorLens);
    if (!vector) return false;
    const elem = element(low, vector);
    return scalarKind(low, elem) !== undefined || planForElement(low, elem) !== undefined;
}

/** Whether a call is `vectorPush(~v, x)` over a direct vector lens. */
export function directVectorPushCall(
    low: WasmLowering,
    i: CallInstruction,
    layoutOf: LayoutLookup,
): { vector: string; element: string } | undefined {
    if (nativeCallName(low, i) !== 'vectorPush' || i.args.length !== 2) return undefined;
    const out = layoutOf(i.out.id),
        lens = layoutOf(i.args[0]!),
        value = layoutOf(i.args[1]!);
    if (!out || !lens || !value || layout(low, out).kind !== 'unit') return undefined;
    const vector = lensVector(low, lens);
    if (!vector) return undefined;
    const elementLayout = element(low, vector);
    if (!sameLayout(low, elementLayout, value)) return undefined;
    return { vector, element: elementLayout };
}

/** Whether a call is `vectorTakeLast(~v)` over a direct vector lens. */
export function directVectorTakeLastCall(
    low: WasmLowering,
    i: CallInstruction,
    layoutOf: LayoutLookup,
): { vector: string; element: string } | undefined {
    if (nativeCallName(low, i) !== 'vectorTakeLast' || i.args.length !== 1) return undefined;
    const out = layoutOf(i.out.id),
        lens = layoutOf(i.args[0]!);
    if (!out || !lens) return undefined;
    const vector = lensVector(low, lens);
    if (!vector) return undefined;
    const elementLayout = element(low, vector);
    if (!sameLayout(low, out, elementLayout)) return undefined;
    return { vector, element: elementLayout };
}

/** Whether a call is `vectorMove(~v, from, to)` over a direct vector lens. */
export function directVectorMoveCall(
    low: WasmLowering,
    i: CallInstruction,
    layoutOf: LayoutLookup,
): { vector: string; element: string } | undefined {
    if (nativeCallName(low, i) !== 'vectorMove' || i.args.length !== 3) return undefined;
    const out = layoutOf(i.out.id),
        lens = layoutOf(i.args[0]!),
        from = layoutOf(i.args[1]!),
        to = layoutOf(i.args[2]!);
    if (!out || !lens || !from || !to) return undefined;
    if (layout(low, out).kind !== 'unit') return undefined;
    if (layout(low, from).kind !== 'i64' || layout(low, to).kind !== 'i64') return undefined;
    const vector = lensVector(low, lens);
    if (!vector) return undefined;
    return { vector, element: element(low, vector) };
}

export function directIndexCall(
    low: WasmLowering,
    i: CallInstruction,
    layoutOf: LayoutLookup,
): { vector: string; element: string } | undefined {
    if (nativeCallName(low, i) !== '[]') return undefined;
    if (i.args.length !== 2) return undefined;
    const indexLayout = layoutOf(i.args[0]!),
        lensLayout = layoutOf(i.args[1]!),
        outLayout = layoutOf(i.out.id);
    if (!indexLayout || !lensLayout || !outLayout) return undefined;
    if (layout(low, indexLayout).kind !== 'i64') return undefined;
    const vector = lensVector(low, lensLayout);
    if (!vector) return undefined;
    if (layout(low, outLayout).origin.kind !== 'lens') return undefined;
    const resultElement = endpoint(low, outLayout);
    const elementLayout = element(low, vector);
    if (!sameLayout(low, resultElement, elementLayout)) return undefined;
    return { vector, element: elementLayout };
}

export type AddressedPlace = {
    readonly layout: string;
    readonly kind: 'scalar' | 'aggregate';
};

export type DirectAccessPlan = {
    readonly directIndex: ReadonlyMap<string, DirectIndexPlan>;
    readonly directAcquires: ReadonlySet<string>;
    readonly elidedAcquires: ReadonlySet<string>;
    readonly skipDefinitions: ReadonlySet<string>;
    readonly unstablePlaces: ReadonlySet<string>;
    readonly inlineValues: ReadonlySet<string>;
    readonly deadSwaps: ReadonlySet<string>;
    /** The bound places that can live in typed locals, and the layout of each. */
    readonly scalarPlaces: ReadonlyMap<string, string>;
    /** Scalar-capable places written or moved in the code, which never track an existing box. */
    readonly scalarWrittenPlaces: ReadonlySet<string>;
    /** Acquires that only name one of `scalarPlaces` for the swap that writes it. */
    readonly scalarAcquires: ReadonlyMap<string, string>;
    /** Local places that need a stable direct cell for a direct call borrow. */
    readonly addressedPlaces: ReadonlyMap<string, AddressedPlace>;
    /** Root acquires of typed scalar locals that pass a raw scalar to a direct call. */
    readonly scalarValueAcquires: ReadonlyMap<string, string>;
    /** Direct invoke sites selected for this code variant. */
    readonly directCalls: ReadonlySet<string>;
    /** Candidate element plans that this code cannot lower directly; the plan must be declined. */
    readonly unplannedElements: ReadonlySet<string>;
};

type ValueUse =
    | { kind: 'borrow'; instr: BorrowInstruction; deferred: boolean }
    | { kind: 'swapLens'; instr: SwapInstruction; deferred: boolean }
    | { kind: 'swapValue'; instr: SwapInstruction; deferred: boolean }
    | { kind: 'callArg'; instr: CallInstruction; index: number; deferred: boolean }
    | { kind: 'callee'; instr: CallInstruction; deferred: boolean }
    | { kind: 'discard'; deferred: boolean }
    | { kind: 'result'; deferred: boolean }
    | { kind: 'bind'; instr: Extract<ConcreteInstruction, { op: 'bind' }>; deferred: boolean }
    | { kind: 'other'; role: string; deferred: boolean };

type PlaceUse =
    | { kind: 'acquire'; instr: AcquireInstruction; deferred: boolean }
    | { kind: 'move'; instr: MoveInstruction; deferred: boolean }
    | { kind: 'read'; instr: ScalarReadInstruction; deferred: boolean }
    | { kind: 'drop-place'; slot: SlotRef; deferred: boolean }
    | { kind: 'end' | 'restored'; deferred: boolean }
    | { kind: 'give'; deferred: boolean }
    | { kind: 'aslens-hold'; deferred: boolean }
    | { kind: 'aslens-backing'; deferred: boolean }
    | { kind: 'other'; role: string; deferred: boolean };

type LoanUse =
    | { kind: 'release'; deferred: boolean }
    | { kind: 'give'; deferred: boolean }
    | { kind: 'other'; role: string; deferred: boolean };

type Provenance = { place: string; path: number[] };

type LensRoot = { place: string; path: number[] | null };
type PlaceOrigin = 'param' | 'capture' | 'local' | 'loan' | 'other';

type BindInfo = { readonly layouts: Set<string>; bad: boolean };

type Collected = {
    valueLayouts: Map<string, string>;
    placeLayouts: Map<string, string>;
    localBinds: Map<string, BindInfo>;
    placeOrigins: Map<string, PlaceOrigin>;
    placeRoots: Map<string, LensRoot>;
    valueRoots: Map<string, LensRoot>;
    valueUses: Map<string, ValueUse[]>;
    placeUses: Map<string, PlaceUse[]>;
    loanUses: Map<string, LoanUse[]>;
    lensProvenance: Map<string, Provenance | undefined>;
    deferredValues: Set<string>;
    deferredCalls: Set<string>;
    acquires: Map<string, AcquireInstruction>;
    swaps: SwapInstruction[];
    calls: CallInstruction[];
    definitions: Map<string, ConcreteInstruction>;
    unknownSwaps: SwapInstruction[];
    lensPlaces: Set<string>;
};

const add = <T>(map: Map<string, T[]>, key: string, item: T): void => {
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
};

function collectValueLayouts(code: ConcreteCode): Map<string, string> {
    const layouts = new Map<string, string>();
    const walk = (block: ConcreteBlock): void => {
        for (const i of block.instructions) {
            const one = i as ConcreteInstruction & {
                out?: { id: string; layout?: string };
            };
            if (one.out?.layout) layouts.set(one.out.id, one.out.layout);
            if (i.op === 'try') layouts.set(i.caught.id, i.caught.layout);
            if (i.op === 'loop' && i.each)
                for (const { id, layout } of loopElements(i.each)) layouts.set(id, layout);
            for (const nested of concreteBlocks(i)) walk(nested);
        }
    };
    walk(code.body);
    return layouts;
}

function patternPlaces(
    low: WasmLowering,
    pattern: IRPattern,
    layoutId: string,
    out: { place: string; layout: string }[],
): void {
    switch (pattern.kind) {
        case 'bind':
            if (pattern.slot.path.length === 0)
                out.push({ place: pattern.slot.place, layout: layoutId });
            break;
        case 'tuple':
            children(low, layoutId).forEach((child, n) => {
                if (pattern.items[n]) patternPlaces(low, pattern.items[n]!, child, out);
            });
            break;
        case 'constructor':
        case 'variant': {
            const field = layout(low, layoutId).fields.find((f) => f.name === pattern.name);
            const variantId = field && 'layout' in field && field.layout ? field.layout : undefined;
            if (!variantId) break;
            if (pattern.items.length === 1) patternPlaces(low, pattern.items[0]!, variantId, out);
            else
                children(low, variantId).forEach((child, n) => {
                    if (pattern.items[n]) patternPlaces(low, pattern.items[n]!, child, out);
                });
            break;
        }
        case 'others':
            patternPlaces(low, pattern.inner, layoutId, out);
            break;
        default:
            break;
    }
}

function binderEntries(
    low: WasmLowering,
    pattern: IRPattern,
    layoutId: string,
    out: { place: string; path: number; permit: boolean; layout: string }[],
): void {
    switch (pattern.kind) {
        case 'bind':
            out.push({
                place: pattern.slot.place,
                path: pattern.slot.path.length,
                permit: pattern.slot.permit !== undefined,
                layout: layoutId,
            });
            break;
        case 'tuple':
            children(low, layoutId).forEach((child, n) => {
                if (pattern.items[n]) binderEntries(low, pattern.items[n]!, child, out);
            });
            break;
        case 'constructor':
        case 'variant': {
            const field = layout(low, layoutId).fields.find((f) => f.name === pattern.name);
            const variantId = field && 'layout' in field && field.layout ? field.layout : undefined;
            if (!variantId) break;
            if (pattern.items.length === 1) binderEntries(low, pattern.items[0]!, variantId, out);
            else
                children(low, variantId).forEach((child, n) => {
                    if (pattern.items[n]) binderEntries(low, pattern.items[n]!, child, out);
                });
            break;
        }
        case 'others':
            binderEntries(low, pattern.inner, layoutId, out);
            break;
        case 'record': {
            for (const field of pattern.fields) {
                let child = layoutId;
                const found = layout(low, layoutId).fields.find((f) => f.name === field.name);
                if (found && 'layout' in found && found.layout) child = found.layout;
                binderEntries(low, field.pattern, child, out);
            }
            if (pattern.rest) binderEntries(low, pattern.rest, layoutId, out);
            break;
        }
        default:
            break;
    }
}

function collect(low: WasmLowering, code: ConcreteCode): Collected {
    const valueLayouts = collectValueLayouts(code);
    const result: Collected = {
        valueLayouts,
        placeLayouts: new Map(),
        localBinds: new Map(),
        placeOrigins: new Map(),
        placeRoots: new Map(),
        valueRoots: new Map(),
        valueUses: new Map(),
        placeUses: new Map(),
        loanUses: new Map(),
        lensProvenance: new Map(),
        deferredValues: new Set(),
        deferredCalls: new Set(),
        acquires: new Map(),
        swaps: [],
        calls: [],
        definitions: new Map(),
        unknownSwaps: [],
        lensPlaces: new Set(),
    };
    const useValue = (id: string, use: ValueUse): void => add(result.valueUses, id, use);
    const usePlace = (place: string, use: PlaceUse): void => add(result.placeUses, place, use);
    const useLoan = (loan: string, use: LoanUse): void => add(result.loanUses, loan, use);

    const seedPattern = (
        pattern: IRPattern,
        layoutId: string,
        origin: PlaceOrigin = 'local',
    ): void => {
        const places: { place: string; layout: string }[] = [];
        patternPlaces(low, pattern, layoutId, places);
        for (const p of places) {
            result.placeLayouts.set(p.place, p.layout);
            if (!result.placeOrigins.has(p.place)) {
                result.placeOrigins.set(p.place, origin);
                result.placeRoots.set(p.place, { place: p.place, path: [] });
            }
        }
    };

    code.parameters.forEach((p) => {
        if (p.lensPlace) {
            result.placeLayouts.set(p.lensPlace, endpoint(low, p.layout));
            result.lensPlaces.add(p.lensPlace);
            result.placeOrigins.set(p.lensPlace, 'param');
            result.placeRoots.set(p.lensPlace, { place: p.lensPlace, path: [] });
        } else seedPattern(p.pattern, p.layout, 'param');
    });
    code.captures.forEach((capture) => {
        if (layout(low, capture.layout).origin.kind === 'lens') {
            result.placeLayouts.set(capture.place, endpoint(low, capture.layout));
            result.lensPlaces.add(capture.place);
            result.placeOrigins.set(capture.place, 'capture');
            result.placeRoots.set(capture.place, { place: capture.place, path: [] });
        } else {
            result.placeLayouts.set(capture.place, capture.layout);
            result.placeOrigins.set(capture.place, 'capture');
            result.placeRoots.set(capture.place, { place: capture.place, path: [] });
        }
    });

    const walkCleanup = (steps: readonly (Cleanup | UnwindStep)[], deferred: boolean): void => {
        for (const step of steps) {
            if (step.kind === 'drop-place')
                usePlace(step.slot.place, { kind: 'drop-place', slot: step.slot, deferred });
            else if (step.kind === 'end') usePlace(step.slot.place, { kind: 'end', deferred });
            else if (step.kind === 'restored')
                usePlace(step.slot.place, { kind: 'restored', deferred });
            else if (step.kind === 'release') useLoan(step.loan, { kind: 'release', deferred });
            else if (step.kind === 'discard') useValue(step.value, { kind: 'discard', deferred });
        }
    };

    const visit = (i: ConcreteInstruction, deferred: boolean): void => {
        const out = 'out' in i ? (i as { out?: { id: string } }).out : undefined;
        if (out) {
            result.definitions.set(out.id, i);
            if (deferred) result.deferredValues.add(out.id);
        }
        switch (i.op) {
            case 'constant':
                break;
            case 'string':
                for (const part of i.parts)
                    useValue(part.value, { kind: 'other', role: 'string', deferred });
                break;
            case 'tuple':
            case 'construct':
            case 'lens-tuple':
            case 'lens-construct':
                for (const item of i.items) useValue(item, { kind: 'other', role: i.op, deferred });
                break;
            case 'move':
                usePlace(i.slot.place, { kind: 'move', instr: i, deferred });
                if (i.slot.path.length === 0) result.placeLayouts.delete(i.slot.place);
                break;
            case 'scalar-read':
            case 'copy-read':
                usePlace(i.slot.place, { kind: 'read', instr: i, deferred });
                break;
            case 'borrow-read':
                usePlace(i.slot.place, { kind: 'other', role: i.op, deferred });
                break;
            case 'acquire': {
                usePlace(i.slot.place, { kind: 'acquire', instr: i, deferred });
                result.acquires.set(i.out.id, i);
                result.lensProvenance.set(i.out.id, {
                    place: i.slot.place,
                    path: positions(i.slot.path),
                });
                {
                    const base = result.placeRoots.get(i.slot.place) ?? {
                        place: i.slot.place,
                        path: [] as number[],
                    };
                    const path =
                        base.path === null ? null : [...base.path, ...positions(i.slot.path)];
                    result.valueRoots.set(i.out.id, { place: base.place, path });
                }
                break;
            }
            case 'swap': {
                useValue(i.lens, { kind: 'swapLens', instr: i, deferred });
                useValue(i.value, { kind: 'swapValue', instr: i, deferred });
                result.swaps.push(i);
                const prov = result.lensProvenance.get(i.lens);
                if (prov) {
                    // Keep the path mapping current for later reads; a mismatch makes the place unstable.
                } else result.unknownSwaps.push(i);
                break;
            }
            case 'give':
                if ('loan' in i.from) useLoan(i.from.loan, { kind: 'give', deferred });
                else usePlace(i.from.place, { kind: 'give', deferred });
                break;
            case 'loop':
                if (i.each) useValue(loopSource(i.each), { kind: 'other', role: 'each', deferred });
                walkBlock(i.body, deferred);
                break;
            case 'scope':
                walkBlock(i.body, deferred);
                if (layout(low, i.out.layout).origin.kind === 'lens') {
                    const root = result.valueRoots.get(i.body.result);
                    if (root) result.valueRoots.set(i.out.id, root);
                }
                break;
            case 'aslens':
                useValue(i.initial, { kind: 'other', role: 'aslens', deferred });
                usePlace(i.backing, { kind: 'aslens-backing', deferred });
                result.placeLayouts.set(i.backing, valueLayouts.get(i.initial) ?? i.cleanup.layout);
                result.lensPlaces.add(i.backing);
                result.placeOrigins.set(i.backing, 'other');
                result.placeRoots.set(i.backing, { place: i.backing, path: [] });
                result.lensProvenance.set(i.out.id, { place: i.backing, path: [] });
                result.valueRoots.set(i.out.id, { place: i.backing, path: [] });
                for (const hold of i.holds) usePlace(hold.place, { kind: 'aslens-hold', deferred });
                walkBlock(i.cleanup, true);
                break;
            case 'make-callable':
                for (const capture of i.captures)
                    useValue(capture.value, { kind: 'other', role: 'capture', deferred });
                break;
            case 'native':
            case 'invoke': {
                result.calls.push(i);
                if (deferred) result.deferredCalls.add(i.out.id);
                if (i.op === 'invoke') useValue(i.callee, { kind: 'callee', instr: i, deferred });
                i.args.forEach((arg, n) =>
                    useValue(arg, { kind: 'callArg', instr: i, index: n, deferred }),
                );
                if (layout(low, i.out.layout).origin.kind === 'lens') {
                    for (const arg of i.args) {
                        const root = result.valueRoots.get(arg);
                        if (root) {
                            result.valueRoots.set(i.out.id, { place: root.place, path: null });
                            break;
                        }
                    }
                }
                walkCleanup(i.unwind ?? [], deferred);
                break;
            }
            case 'case': {
                useValue(i.value, { kind: 'other', role: 'case', deferred });
                for (const arm of i.cases) {
                    for (const p of armPatterns(arm.pattern))
                        seedPattern(p, valueLayouts.get(i.value) ?? '');
                    for (const p of armPatterns(arm.pattern)) {
                        const binders: {
                            place: string;
                            path: number;
                            permit: boolean;
                            layout: string;
                        }[] = [];
                        binderEntries(low, p, valueLayouts.get(i.value) ?? '', binders);
                        for (const one of binders) {
                            let info = result.localBinds.get(one.place);
                            if (!info)
                                result.localBinds.set(
                                    one.place,
                                    (info = { layouts: new Set(), bad: false }),
                                );
                            if (one.path !== 0 || one.permit || deferred) info.bad = true;
                            else info.layouts.add(one.layout);
                        }
                    }
                    walkCleanup(arm.setup ?? [], deferred);
                    walkBlock(arm.body, deferred);
                    walkCleanup(arm.restored ?? [], deferred);
                    if (layout(low, i.out.layout).origin.kind === 'lens') {
                        const root = result.valueRoots.get(arm.body.result);
                        if (root) result.valueRoots.set(i.out.id, root);
                    }
                }
                break;
            }
            case 'case-focus': {
                useValue(i.value, { kind: 'other', role: 'case-focus', deferred });
                for (const arm of i.cases) {
                    usePlace(arm.place, { kind: 'other', role: 'focus-place', deferred });
                    useLoan(arm.loan, { kind: 'other', role: 'focus-loan', deferred });
                    walkCleanup(arm.setup ?? [], deferred);
                    walkBlock(arm.body, deferred);
                    walkCleanup(arm.restored ?? [], deferred);
                }
                break;
            }
            case 'try':
                walkBlock(i.body, deferred);
                walkBlock(i.handler, deferred);
                if (layout(low, i.out.layout).origin.kind === 'lens') {
                    const root =
                        result.valueRoots.get(i.body.result) ??
                        result.valueRoots.get(i.handler.result);
                    if (root) result.valueRoots.set(i.out.id, root);
                }
                break;
            case 'throw':
                useValue(i.value, { kind: 'other', role: 'throw', deferred });
                walkCleanup(i.unwind ?? [], deferred);
                break;
            case 'trap':
                break;
            case 'bind': {
                useValue(i.value, { kind: 'bind', instr: i, deferred });
                const valueLayout = valueLayouts.get(i.value);
                if (valueLayout) {
                    seedPattern(i.pattern, valueLayout, 'local');
                    const binders: {
                        place: string;
                        path: number;
                        permit: boolean;
                        layout: string;
                    }[] = [];
                    binderEntries(low, i.pattern, valueLayout, binders);
                    for (const one of binders) {
                        let info = result.localBinds.get(one.place);
                        if (!info)
                            result.localBinds.set(
                                one.place,
                                (info = { layouts: new Set(), bad: false }),
                            );
                        if (one.path !== 0 || one.permit || deferred) info.bad = true;
                        else info.layouts.add(one.layout);
                    }
                    const root = result.valueRoots.get(i.value);
                    if (root && layout(low, valueLayout).origin.kind === 'lens') {
                        const places: { place: string; layout: string }[] = [];
                        patternPlaces(low, i.pattern, valueLayout, places);
                        for (const one of places)
                            result.placeRoots.set(one.place, {
                                place: root.place,
                                path: root.path === null ? null : [...root.path],
                            });
                    }
                }
                break;
            }
            case 'borrow': {
                useValue(i.lens, { kind: 'borrow', instr: i, deferred });
                const loan = low.loans.get(i.loan);
                const lensLayout = valueLayouts.get(i.lens);
                const root = result.valueRoots.get(i.lens);
                if (loan && lensLayout) {
                    result.placeLayouts.set(loan.place, endpoint(low, lensLayout));
                    result.lensPlaces.add(loan.place);
                    if (!result.placeOrigins.has(loan.place)) {
                        result.placeOrigins.set(loan.place, 'loan');
                        if (root)
                            result.placeRoots.set(loan.place, {
                                place: root.place,
                                path: root.path === null ? null : [...root.path],
                            });
                    }
                }
                if (loan && root) {
                    for (const owner of loan.owners ?? []) {
                        if (owner.place === loan.place) continue;
                        if (!result.placeRoots.has(owner.place))
                            result.placeRoots.set(owner.place, {
                                place: root.place,
                                path: root.path === null ? null : [...root.path],
                            });
                    }
                }
                break;
            }
            default:
                break;
        }
    };

    const walkBlock = (block: ConcreteBlock, deferred: boolean): void => {
        for (const i of block.instructions) visit(i, deferred);
        useValue(block.result, { kind: 'result', deferred });
        walkCleanup(block.cleanup, deferred);
    };
    walkBlock(code.body, false);
    return result;
}

const borrowReadsOnly = (
    low: WasmLowering,
    data: Collected,
    instr: BorrowInstruction,
    validateRead?: (read: Extract<PlaceUse, { kind: 'read' }>, path: readonly unknown[]) => boolean,
): boolean => {
    const loan = low.loans.get(instr.loan);
    if (!loan || !loan.owners || loan.owners.length === 0) return false;
    for (const use of data.loanUses.get(instr.loan) ?? [])
        if (use.kind !== 'release' || use.deferred) return false;
    for (const use of data.placeUses.get(loan.place) ?? []) {
        if (use.kind !== 'read' || use.deferred) return false;
        if (validateRead && !validateRead(use, use.instr.slot.path)) return false;
    }
    return true;
};

const canSwapLayout = (low: WasmLowering, layoutId: string | undefined): boolean => {
    if (layoutId === undefined) return false;
    if (scalarKind(low, layoutId) !== undefined) return true;
    if (planForElement(low, layoutId) !== undefined) return true;
    if (dataShape(low, layoutId)) return true;
    return layout(low, layoutId).kind === 'unit';
};

const canReadLayout = (low: WasmLowering, layoutId: string | undefined): boolean => {
    if (canSwapLayout(low, layoutId)) return true;
    if (layoutId === undefined) return false;
    const kind = layout(low, layoutId).kind;
    return kind === 'string' || kind === 'unit';
};

const isScalarReadMapping = (
    low: WasmLowering,
    elementLayout: string,
    outLayout: string,
    path: readonly unknown[],
): boolean => {
    const shape = placeFieldSteps(low, elementLayout, path, planForElement(low, elementLayout));
    return (
        shape !== undefined &&
        sameLayout(low, shape.layout, outLayout) &&
        scalarKind(low, shape.layout) !== undefined
    );
};

/**
 * Checks every use of an acquired place lens. Only direct swaps, duplicate/copy reads, reader
 * calls and extra known direct consumers are admitted; any other use escapes to a generic lens.
 */
const acquireValueUsesSafe = (
    low: WasmLowering,
    data: Collected,
    layoutOf: LayoutLookup,
    id: string,
    layoutId: string,
    extra?: (use: Extract<ValueUse, { kind: 'callArg' }>, call: CallInstruction) => boolean,
): boolean => {
    for (const use of data.valueUses.get(id) ?? []) {
        if (use.deferred) return false;
        if (use.kind === 'discard') continue;
        if (use.kind === 'swapLens' && use.instr.lens === id) {
            const valueLayout = data.valueLayouts.get(use.instr.value);
            const outLayout = data.valueLayouts.get(use.instr.out.id);
            if (
                valueLayout === undefined ||
                outLayout === undefined ||
                !sameLayout(low, layoutId, valueLayout) ||
                !sameLayout(low, layoutId, outLayout) ||
                !canSwapLayout(low, layoutId)
            )
                return false;
            continue;
        }
        if (use.kind === 'callArg') {
            const call = use.instr;
            if (extra?.(use, call)) continue;
            if (nativeCallName(low, call) === 'dup' && call.args.length === 1 && use.index === 0) {
                const outLayout = data.valueLayouts.get(call.out.id);
                if (
                    outLayout !== undefined &&
                    sameLayout(low, layoutId, outLayout) &&
                    canReadLayout(low, layoutId)
                )
                    continue;
            }
            const reader = scalarReaderCall(low, call, use.index, layoutOf);
            if (
                reader &&
                reader.readPath.length === 0 &&
                sameLayout(low, layoutId, reader.paramReadLayout) &&
                sameLayout(low, call.out.layout, reader.readLayout) &&
                scalarKind(low, layoutId) !== undefined
            )
                continue;
            return false;
        }
        return false;
    }
    return true;
};

/**
 * A borrow of a direct element token is safe when every use reads a scalar field, or acquires a
 * field whose uses are direct swaps/reads. This works for planned inline elements and generic
 * boxed element records alike; any escaping use declines the direct access.
 */
const borrowPlanSafe = (
    low: WasmLowering,
    data: Collected,
    layoutOf: LayoutLookup,
    instr: BorrowInstruction,
    elementLayout: string,
    extra?: (use: Extract<ValueUse, { kind: 'callArg' }>, call: CallInstruction) => boolean,
): boolean => {
    const plan = planForElement(low, elementLayout);
    const loan = low.loans.get(instr.loan);
    if (!loan || !loan.owners || loan.owners.length === 0) return false;
    for (const use of data.loanUses.get(instr.loan) ?? [])
        if (use.kind !== 'release' || use.deferred) return false;
    for (const use of data.placeUses.get(loan.place) ?? []) {
        if (use.deferred) return false;
        if (use.kind === 'read') {
            if (
                !isScalarReadMapping(
                    low,
                    elementLayout,
                    data.valueLayouts.get(use.instr.out.id) ?? '',
                    positions(use.instr.slot.path),
                )
            )
                return false;
            continue;
        }
        if (use.kind === 'acquire') {
            const acquire = use.instr;
            const shape =
                acquire.slot.path.length === 0
                    ? { layout: elementLayout, steps: [] }
                    : placeFieldSteps(low, elementLayout, positions(acquire.slot.path), plan);
            if (!shape || !canSwapLayout(low, shape.layout)) return false;
            if (!acquireValueUsesSafe(low, data, layoutOf, acquire.out.id, shape.layout, extra))
                return false;
            continue;
        }
        return false;
    }
    return true;
};

/** Whether a concrete code only reads/writes through a lens parameter, never giving or exposing it. */
function lensParamAliasSafe(code: ConcreteCode, place: string): boolean {
    const bindsPlace = (pattern: IRPattern): boolean => {
        switch (pattern.kind) {
            case 'bind':
                return pattern.slot.place === place;
            case 'tuple':
                return pattern.items.some(bindsPlace);
            case 'constructor':
            case 'variant':
                return pattern.items.some(bindsPlace);
            case 'others':
                return bindsPlace(pattern.inner);
            case 'record':
                return (
                    pattern.fields.some((field) => bindsPlace(field.pattern)) ||
                    (pattern.rest ? bindsPlace(pattern.rest) : false)
                );
            default:
                return false;
        }
    };
    const cleanupSafe = (steps: readonly (Cleanup | UnwindStep)[]): boolean => {
        for (const step of steps) {
            if (step.kind === 'restored' && step.slot.place === place) continue;
            if (step.kind === 'drop-place' && step.slot.place === place) return false;
            if (step.kind === 'end' && step.slot.place === place) return false;
        }
        return true;
    };
    const walk = (block: ConcreteBlock): boolean => {
        for (const i of block.instructions) {
            switch (i.op) {
                case 'acquire':
                    break;
                case 'borrow':
                    break;
                case 'move':
                    if (i.slot.place === place) return false;
                    break;
                case 'scalar-read':
                case 'copy-read':
                case 'borrow-read':
                    if (i.slot.place === place && i.slot.path.length === 0) return false;
                    break;
                case 'aslens':
                    if (i.backing === place) return false;
                    if (i.holds.some((h) => h.place === place)) return false;
                    if (!walk(i.cleanup)) return false;
                    break;
                case 'give':
                    if ('place' in i.from && i.from.place === place) return false;
                    break;
                case 'bind':
                    if (bindsPlace(i.pattern)) return false;
                    break;
                case 'loop':
                case 'scope':
                    if (!walk(i.body)) return false;
                    break;
                case 'try':
                    if (!walk(i.body) || !walk(i.handler)) return false;
                    break;
                case 'case': {
                    for (const arm of i.cases) {
                        if (armPatterns(arm.pattern).some(bindsPlace)) return false;
                        if (!cleanupSafe(arm.setup ?? [])) return false;
                        if (!walk(arm.body)) return false;
                        if (!cleanupSafe(arm.restored ?? [])) return false;
                    }
                    break;
                }
                case 'case-focus': {
                    for (const arm of i.cases) {
                        if (arm.place === place) return false;
                        if (!cleanupSafe(arm.setup ?? [])) return false;
                        if (!walk(arm.body)) return false;
                        if (!cleanupSafe(arm.restored ?? [])) return false;
                    }
                    break;
                }
                default:
                    break;
            }
            const unwind = (i as { unwind?: readonly UnwindStep[] }).unwind;
            if (unwind && !cleanupSafe(unwind)) return false;
        }
        return cleanupSafe(block.cleanup);
    };
    return walk(code.body);
}

function lensArgAliasSafe(low: WasmLowering, call: CallInstruction, argIndex: number): boolean {
    if (scalarReaderCall(low, call, argIndex) && argIndex === 0) return true;
    if (argIndex === 1 && vectorFieldReaderCall(low, call)) return true;
    if (call.op !== 'invoke') return false;
    const wrapper = callWrapperOf(low, call);
    if (!wrapper || wrapper.kind !== 'invoke') return false;
    const callee = codeById(low).get(wrapper.code);
    if (!callee || call.args.length !== callee.parameters.length) return false;
    const parameter = callee.parameters[argIndex];
    if (!parameter?.lensPlace) return false;
    if (layout(low, parameter.layout).origin.kind !== 'lens') return false;
    return lensParamAliasSafe(callee, parameter.lensPlace);
}

type CodeVariant = 'boxed' | 'direct';

export function analyzeDirectAccess(
    low: WasmLowering,
    code: ConcreteCode,
    variant: CodeVariant = 'boxed',
): DirectAccessPlan {
    const data = collect(low, code);
    const layoutOf: LayoutLookup = (id) => data.valueLayouts.get(id);
    const unstable = new Set<string>();
    const escaped = new Set<string>();

    // A write through a known place path with a different layout changes that place's shape.
    for (const swap of data.swaps) {
        const prov = data.lensProvenance.get(swap.lens);
        if (!prov) continue;
        const start = data.placeLayouts.get(prov.place);
        const mapped = start ? staticPath(low, start, prov.path) : undefined;
        const valueLayout = data.valueLayouts.get(swap.value);
        if (!mapped || !valueLayout || !sameLayout(low, mapped.layout, valueLayout))
            unstable.add(prov.place);
    }

    const escapeValue = (id: string): void => {
        const prov = data.lensProvenance.get(id);
        if (prov) escaped.add(prov.place);
    };
    const directCallCache = new Map<
        string,
        'size' | 'swap' | 'index' | 'push' | 'take' | 'move' | 'none'
    >();
    const directKind = (
        i: CallInstruction,
    ): 'size' | 'swap' | 'index' | 'push' | 'take' | 'move' | 'none' => {
        const cached = directCallCache.get(i.out.id);
        if (cached) return cached;
        let kind: 'size' | 'swap' | 'index' | 'push' | 'take' | 'move' | 'none' = 'none';
        if (!data.deferredCalls.has(i.out.id)) {
            if (directSizeCall(low, i, layoutOf)) kind = 'size';
            else if (directSwapElementsCall(low, i, layoutOf)) kind = 'swap';
            else if (directVectorPushCall(low, i, layoutOf)) kind = 'push';
            else if (directVectorTakeLastCall(low, i, layoutOf)) kind = 'take';
            else if (directVectorMoveCall(low, i, layoutOf)) kind = 'move';
        }
        directCallCache.set(i.out.id, kind);
        return kind;
    };
    const indexProducer = new Map<string, { vector: string; element: string }>();
    for (const i of data.calls) {
        if (data.deferredCalls.has(i.out.id)) continue;
        const indexed = directIndexCall(low, i, layoutOf);
        if (indexed) indexProducer.set(i.out.id, indexed);
    }
    // Record places exposed to calls, returns, captures or other escaping uses.
    for (const [id, uses] of data.valueUses)
        for (const use of uses) {
            if (use.kind === 'callArg') {
                const kind = directKind(use.instr);
                const indexed = indexProducer.has(use.instr.out.id) && use.index === 1;
                const direct =
                    !use.deferred &&
                    ((kind === 'size' && use.index === 0) ||
                        (kind === 'swap' && use.index === 0) ||
                        ((kind === 'push' || kind === 'take' || kind === 'move') &&
                            use.index === 0) ||
                        indexed ||
                        scalarReaderCall(low, use.instr, use.index, layoutOf) !== undefined ||
                        (vectorFieldReaderCall(low, use.instr, layoutOf) !== undefined &&
                            use.index === 1));
                if (!direct) escapeValue(id);
            } else if (
                use.kind === 'result' ||
                use.kind === 'bind' ||
                (use.kind === 'other' &&
                    [
                        'case-focus',
                        'each',
                        'capture',
                        'throw',
                        'string',
                        'tuple',
                        'construct',
                        'lens-tuple',
                        'lens-construct',
                    ].includes(use.role))
            )
                escapeValue(id);
        }
    for (const [place, uses] of data.placeUses)
        for (const use of uses) {
            if (use.kind === 'give' || use.kind === 'aslens-hold') unstable.add(place);
        }
    if (data.unknownSwaps.length) {
        for (const place of escaped) unstable.add(place);
        for (const place of data.lensPlaces) unstable.add(place);
    }

    type InvokeTarget = {
        readonly plan: DirectCodePlan;
        readonly params: readonly DirectParamForm[];
    };
    const constantUnits = new Set(
        low.program.semantic.program.units.filter((u) => u.constant).map((u) => u.id),
    );
    const constantCodes = new Set(
        low.program.code
            .filter(
                (c) =>
                    c.function !== undefined &&
                    constantUnits.has(c.unit) &&
                    c.parameters.length === 0,
            )
            .map((c) => c.id),
    );
    const callTarget = (call: CallInstruction): InvokeTarget | undefined => {
        if (call.op !== 'invoke' || !call.wrapper) return undefined;
        if ('field' in call && call.field !== undefined) return undefined;
        const wrapper = low.wrapperDefinitions.get(call.wrapper);
        if (!wrapper || wrapper.kind !== 'invoke') return undefined;
        if (constantCodes.has(wrapper.code)) return undefined;
        const plan = low.directPlans.get(wrapper.code);
        if (!plan || call.args.length !== plan.params.length) return undefined;
        return { plan, params: plan.params };
    };
    const selectedCalls = new Set<string>();
    for (const call of data.calls) if (callTarget(call)) selectedCalls.add(call.out.id);

    const variantPlan = variant === 'direct' ? low.directPlans.get(code.id) : undefined;
    const paramByPlace = new Map<string, number>();
    code.parameters.forEach((p, n) => {
        if (p.lensPlace) paramByPlace.set(p.lensPlace, n);
        else {
            const places: { place: string; layout: string }[] = [];
            patternPlaces(low, p.pattern, p.layout, places);
            for (const one of places) paramByPlace.set(one.place, n);
        }
    });
    const rootParamForm = (place: string, rootLayout: string): DirectParamForm | undefined => {
        if (!variantPlan || data.placeOrigins.get(place) !== 'param') return undefined;
        const index = paramByPlace.get(place);
        if (index === undefined) return undefined;
        const parameter = code.parameters[index];
        if (!parameter) return undefined;
        const form = variantPlan.params[index];
        if (!form) return undefined;
        void rootLayout;
        return form;
    };

    type PlanState = {
        readonly selected: ReadonlySet<string>;
        readonly addressed: Map<string, AddressedPlace>;
        readonly scalarValueAcquires: Map<string, string>;
        readonly directIndex: Map<string, DirectIndexPlan>;
        readonly directAcquires: Set<string>;
        readonly elidedAcquires: Set<string>;
        readonly scalarPlaces: Map<string, string>;
        readonly scalarAcquires: Map<string, string>;
        readonly scalarWrittenPlaces: Set<string>;
        readonly skipDefinitions: Set<string>;
        readonly unplannedElements: Set<string>;
        readonly inlineValues: Set<string>;
        readonly deadSwaps: Set<string>;
        readonly nextSelected: Set<string>;
    };

    const computePlan = (selected: ReadonlySet<string>): PlanState => {
        const scalarWrites = writesInLoopCode(low, code, data);

        // Local places that must have a stable direct cell for a selected direct call.
        const addressed = new Map<string, AddressedPlace>();
        const placeUsesSafe = (place: string, visiting: Set<string>): boolean => {
            if (visiting.has(place)) return true;
            visiting.add(place);
            const safe = ((): boolean => {
                for (const use of data.placeUses.get(place) ?? []) {
                    if (use.deferred) return false;
                    switch (use.kind) {
                        case 'read':
                            break;
                        case 'move':
                            break;
                        case 'acquire':
                            if (!valueTokenSafe(use.instr.out.id, visiting)) return false;
                            break;
                        case 'drop-place':
                            if (use.slot.path.length) return false;
                            break;
                        case 'give':
                        case 'aslens-hold':
                        case 'aslens-backing':
                        case 'end':
                        case 'restored':
                        case 'other':
                            return false;
                    }
                }
                return true;
            })();
            visiting.delete(place);
            return safe;
        };
        const valueTokenSafe = (valueId: string, visiting: Set<string>): boolean => {
            for (const use of data.valueUses.get(valueId) ?? []) {
                if (use.deferred) return false;
                if (use.kind === 'discard') continue;
                if (use.kind === 'swapLens' && use.instr.lens === valueId) {
                    const valueLayout = data.valueLayouts.get(use.instr.value);
                    const outLayout = data.valueLayouts.get(use.instr.out.id);
                    const lensLayout = data.valueLayouts.get(valueId);
                    const tokenLayout = lensLayout ? endpoint(low, lensLayout) : undefined;
                    if (
                        !tokenLayout ||
                        !valueLayout ||
                        !outLayout ||
                        !sameLayout(low, tokenLayout, valueLayout) ||
                        !sameLayout(low, tokenLayout, outLayout) ||
                        !canSwapLayout(low, tokenLayout)
                    )
                        return false;
                    continue;
                }
                if (use.kind === 'callArg') {
                    const call = use.instr;
                    const target = callTarget(call);
                    if (target && selected.has(call.out.id)) {
                        const form = target.params[use.index];
                        if (!form || form.kind === 'boxed' || form.kind === 'scalar') return false;
                        continue;
                    }
                    if (
                        nativeCallName(low, call) === 'dup' &&
                        call.args.length === 1 &&
                        use.index === 0
                    )
                        continue;
                    const kind = directKind(call);
                    if (kind === 'size' && use.index === 0) continue;
                    if (kind === 'swap' && use.index === 0) continue;
                    const indexed = directIndexCall(low, call, layoutOf);
                    if (indexed && use.index === 1) continue;
                    if (scalarReaderCall(low, call, use.index, layoutOf)) continue;
                    if (vectorFieldReaderCall(low, call, layoutOf) && use.index === 1) continue;
                    return false;
                }
                if (use.kind === 'borrow' && use.instr.lens === valueId) {
                    const loan = low.loans.get(use.instr.loan);
                    if (!loan) return false;
                    for (const loanUse of data.loanUses.get(use.instr.loan) ?? []) {
                        if (loanUse.deferred) return false;
                        if (loanUse.kind !== 'release') return false;
                    }
                    if (!placeUsesSafe(loan.place, visiting)) return false;
                    continue;
                }
                return false;
            }
            return true;
        };
        for (const call of data.calls) {
            if (!selected.has(call.out.id)) continue;
            const target = callTarget(call);
            if (!target) continue;
            target.params.forEach((form, index) => {
                if (
                    form.kind !== 'scalar-storage' &&
                    form.kind !== 'storage' &&
                    !(form.kind === 'pointer' && form.lens)
                )
                    return;
                const argId = call.args[index]!;
                const root = data.valueRoots.get(argId);
                if (!root || root.path === null) return;
                const place = root.place;
                if (data.placeOrigins.get(place) !== 'local') return;
                const info = data.localBinds.get(place);
                if (!info || info.bad || info.layouts.size !== 1) return;
                const layoutId = [...info.layouts][0]!;
                const scalar = scalarKind(low, layoutId) !== undefined;
                if (!scalar && !directAggregateLayout(low, layoutId)) return;
                if (!placeUsesSafe(place, new Set())) return;
                addressed.set(place, { layout: layoutId, kind: scalar ? 'scalar' : 'aggregate' });
            });
        }

        const scalarTokenUse = (use: ValueUse): boolean => {
            if (use.deferred) return false;
            if (use.kind === 'discard') return true;
            if (use.kind !== 'callArg') return false;
            const call = use.instr;
            if (selected.has(call.out.id)) {
                const target = callTarget(call);
                if (target?.params[use.index]?.kind === 'scalar-value') return true;
            }
            if (nativeCallName(low, call) === 'dup' && call.args.length === 1 && use.index === 0)
                return true;
            if (scalarReaderCall(low, call, use.index, layoutOf)) return true;
            return false;
        };
        const readOnlyAcquireIds = new Set<string>();
        for (const [id, acquire] of data.acquires) {
            if (acquire.slot.path.length || data.deferredValues.has(id)) continue;
            const uses = data.valueUses.get(id) ?? [];
            if (!uses.length) continue;
            if (!uses.every(scalarTokenUse)) continue;
            if (addressed.has(acquire.slot.place)) continue;
            readOnlyAcquireIds.add(id);
        }
        let scalarCandidates = eligibleScalarPlaces(low, code, scalarWrites, readOnlyAcquireIds);
        scalarCandidates = new Map(
            [...scalarCandidates].filter(([place]) => !addressed.has(place)),
        );
        const scalarValueAcquires = new Map<string, string>();
        for (const [id, acquire] of data.acquires) {
            if (!readOnlyAcquireIds.has(id) || data.deferredValues.has(id)) continue;
            const place = acquire.slot.place;
            if (!scalarCandidates.has(place)) continue;
            const uses = data.valueUses.get(id) ?? [];
            if (uses.every(scalarTokenUse)) scalarValueAcquires.set(id, place);
        }

        const selectedDirectArgSafe = (
            use: Extract<ValueUse, { kind: 'callArg' }>,
            call: CallInstruction,
        ): boolean => {
            if (!selected.has(call.out.id)) return false;
            const target = callTarget(call);
            const form = target?.params[use.index];
            if (!form) return false;
            const argLayout = data.valueLayouts.get(call.args[use.index]!);
            if (!argLayout || layout(low, argLayout).origin.kind !== 'lens') return false;
            if (compositeLensLayout(low, argLayout)) return false;
            const focused = endpoint(low, argLayout);
            if (form.kind === 'scalar-value' || form.kind === 'scalar-storage')
                return (
                    scalarKind(low, focused) !== undefined &&
                    sameLayout(low, form.valueLayout, focused)
                );
            if ((form.kind === 'pointer' && form.lens) || form.kind === 'storage')
                return (
                    directAggregateLayout(low, focused) &&
                    sameLayout(low, form.valueLayout, focused)
                );
            return false;
        };

        const directIndex = new Map<string, DirectIndexPlan>();
        const borrowedDirectAcquires = new Set<string>();
        for (const i of data.calls) {
            if (data.deferredCalls.has(i.out.id) || data.deferredValues.has(i.out.id)) continue;
            const indexed = indexProducer.get(i.out.id);
            if (!indexed) continue;
            const parent = i.args[1]!,
                index = i.args[0]!;
            if (!data.acquires.has(parent)) continue;
            const elem = indexed.element;
            const plannedPlan = planForElement(low, elem);
            const planned = plannedPlan !== undefined;
            let ok = true;
            for (const use of data.valueUses.get(i.out.id) ?? []) {
                if (use.deferred) {
                    ok = false;
                    break;
                }
                if (use.kind === 'discard') continue;
                if (use.kind === 'borrow') {
                    if (
                        !borrowPlanSafe(low, data, layoutOf, use.instr, elem, selectedDirectArgSafe)
                    ) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (use.kind === 'swapLens' && use.instr.lens === i.out.id) {
                    if (!canSwapLayout(low, elem)) {
                        ok = false;
                        break;
                    }
                    const valueLayout = data.valueLayouts.get(use.instr.value);
                    const outLayout = data.valueLayouts.get(use.instr.out.id);
                    if (
                        !valueLayout ||
                        !outLayout ||
                        !sameLayout(low, elem, valueLayout) ||
                        !sameLayout(low, elem, outLayout)
                    ) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (use.kind === 'callArg') {
                    const call = use.instr;
                    const target = callTarget(call);
                    if (target && selected.has(call.out.id)) {
                        const form = target.params[use.index];
                        if (!form) {
                            ok = false;
                            break;
                        }
                        if (form.kind === 'scalar-value' || form.kind === 'scalar-storage') {
                            if (
                                scalarKind(low, elem) === undefined ||
                                !sameLayout(low, form.valueLayout, elem) ||
                                (planned && plannedPlan.kind !== 'scalar')
                            ) {
                                ok = false;
                                break;
                            }
                            continue;
                        }
                        if (form.kind === 'pointer' && form.lens) {
                            if (
                                !directAggregateLayout(low, form.valueLayout) ||
                                !sameLayout(low, form.valueLayout, elem) ||
                                (planned && plannedPlan.kind !== 'record')
                            ) {
                                ok = false;
                                break;
                            }
                            continue;
                        }
                        if (form.kind === 'storage') {
                            if (
                                !directAggregateLayout(low, form.valueLayout) ||
                                !sameLayout(low, form.valueLayout, elem) ||
                                (planned && plannedPlan.kind !== 'record')
                            ) {
                                ok = false;
                                break;
                            }
                            continue;
                        }
                        ok = false;
                        break;
                    }
                }
                if (use.kind === 'callArg' && use.index === 0 && use.instr.args.length === 1) {
                    const reader = scalarReaderCall(low, use.instr, 0, layoutOf);
                    if (reader) {
                        const shape = placeFieldSteps(
                            low,
                            elem,
                            reader.readPath,
                            planForElement(low, elem),
                        );
                        if (
                            !sameLayout(low, elem, reader.paramReadLayout) ||
                            !shape ||
                            !sameLayout(low, shape.layout, reader.readLayout) ||
                            scalarKind(low, shape.layout) === undefined
                        ) {
                            ok = false;
                            break;
                        }
                        continue;
                    }
                    if (nativeCallName(low, use.instr) !== 'dup') {
                        ok = false;
                        break;
                    }
                    const outLayout = data.valueLayouts.get(use.instr.out.id);
                    if (
                        !canReadLayout(low, elem) ||
                        !outLayout ||
                        !sameLayout(low, elem, outLayout)
                    ) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                ok = false;
                break;
            }
            if (!ok) continue;
            const adapters = i.args.filter(
                (arg) =>
                    data.valueLayouts.get(arg) &&
                    layout(low, data.valueLayouts.get(arg)!).origin.kind === 'lens',
            );
            directIndex.set(i.out.id, {
                index,
                parent,
                adapters,
                elementLayout: elem,
                vectorLayout: indexed.vector,
            });
            for (const use of data.valueUses.get(i.out.id) ?? []) {
                if (use.kind !== 'borrow') continue;
                const loan = low.loans.get(use.instr.loan);
                if (!loan) continue;
                for (const placeUse of data.placeUses.get(loan.place) ?? [])
                    if (placeUse.kind === 'acquire')
                        borrowedDirectAcquires.add(placeUse.instr.out.id);
            }
        }

        const directAcquires = new Set<string>();
        for (const [id, acquire] of data.acquires) {
            if (acquire.slot.path.length === 0) continue;
            if (data.deferredValues.has(id)) continue;
            if (unstable.has(acquire.slot.place)) continue;
            if (data.lensPlaces.has(acquire.slot.place)) continue;
            const startLayout = data.placeLayouts.get(acquire.slot.place);
            if (!startLayout) continue;
            const shape = placeFieldSteps(low, startLayout, positions(acquire.slot.path));
            if (!shape || !canReadLayout(low, shape.layout)) continue;
            const extra = (
                use: Extract<ValueUse, { kind: 'callArg' }>,
                call: CallInstruction,
            ): boolean => {
                const argLayout = data.valueLayouts.get(call.args[use.index]!);
                if (!argLayout || layout(low, argLayout).origin.kind !== 'lens') return false;
                const focused = endpoint(low, argLayout);
                if (!sameLayout(low, focused, shape.layout)) return false;
                if (directIndex.has(call.out.id) && use.index === 1) return true;
                if (selected.has(call.out.id)) {
                    const form = callTarget(call)?.params[use.index];
                    if (form && form.kind !== 'boxed' && form.kind !== 'scalar') return true;
                }
                const kind = directKind(call);
                if (kind === 'size' && use.index === 0) return true;
                if (kind === 'swap' && use.index === 0) return true;
                if (vectorFieldReaderCall(low, call, layoutOf) && use.index === 1) return true;
                return false;
            };
            if (!acquireValueUsesSafe(low, data, layoutOf, id, shape.layout, extra)) continue;
            directAcquires.add(id);
        }

        const tokenRoot = (
            argId: string,
            expectedKind: 'storage' | 'scalar-storage' | 'scalar-value' | 'pointer',
            expectedLayout: string,
        ): boolean => {
            if (scalarValueAcquires.has(argId)) return expectedKind === 'scalar-value';
            if (borrowedDirectAcquires.has(argId)) {
                const argLayout = data.valueLayouts.get(argId);
                if (
                    !argLayout ||
                    layout(low, argLayout).origin.kind !== 'lens' ||
                    compositeLensLayout(low, argLayout) ||
                    !sameLayout(low, endpoint(low, argLayout), expectedLayout)
                )
                    return false;
                if (expectedKind === 'scalar-storage' || expectedKind === 'scalar-value')
                    return scalarKind(low, expectedLayout) !== undefined;
                if (expectedKind === 'storage' || expectedKind === 'pointer')
                    return directAggregateLayout(low, expectedLayout);
                return false;
            }
            if (directAcquires.has(argId)) {
                const argLayout = data.valueLayouts.get(argId);
                if (!argLayout || !sameLayout(low, endpoint(low, argLayout), expectedLayout))
                    return false;
                return true;
            }
            if (directIndex.has(argId)) {
                const indexed = indexProducer.get(argId);
                if (!indexed || !sameLayout(low, indexed.element, expectedLayout)) return false;
                const plan = planForElement(low, indexed.element);
                if (expectedKind === 'storage')
                    return (
                        directAggregateLayout(low, expectedLayout) &&
                        (plan === undefined || plan.kind === 'record')
                    );
                if (expectedKind === 'scalar-storage' || expectedKind === 'scalar-value')
                    return (
                        scalarKind(low, expectedLayout) !== undefined &&
                        (plan === undefined || plan.kind === 'scalar')
                    );
                return (
                    directAggregateLayout(low, expectedLayout) &&
                    (plan === undefined || plan.kind === 'record')
                );
            }
            const root = data.valueRoots.get(argId);
            if (!root || root.path === null) return false;
            const place = root.place;
            const info = addressed.get(place);
            if (info) {
                if (expectedKind === 'scalar-value')
                    return scalarKind(low, expectedLayout) !== undefined;
                if (expectedKind === 'scalar-storage')
                    return scalarKind(low, expectedLayout) !== undefined;
                return true;
            }
            const form = rootParamForm(place, '');
            if (!form) {
                if (expectedKind === 'pointer' || expectedKind === 'scalar-value') {
                    // A descriptor or owned/borrowed value can still be converted without a token.
                    return true;
                }
                return false;
            }
            if (form.kind === 'boxed') return false;
            if (expectedKind === 'storage') {
                if (form.kind === 'storage') return true;
                if (form.kind === 'pointer' && form.lens && root.path.length > 0) {
                    const shape = placeFieldSteps(low, form.valueLayout, root.path);
                    return shape !== undefined && sameLayout(low, shape.layout, expectedLayout);
                }
                return false;
            }
            if (expectedKind === 'scalar-storage') {
                if (form.kind === 'scalar-storage') return true;
                if (form.kind === 'pointer' && form.lens && root.path.length > 0) {
                    const shape = placeFieldSteps(low, form.valueLayout, root.path);
                    return (
                        shape !== undefined &&
                        scalarKind(low, shape.layout) !== undefined &&
                        sameLayout(low, shape.layout, expectedLayout)
                    );
                }
                return false;
            }
            if (expectedKind === 'scalar-value') {
                if (form.kind === 'scalar-value' || form.kind === 'scalar-storage') return true;
                if (form.kind === 'pointer' && form.lens && root.path.length > 0) {
                    const shape = placeFieldSteps(low, form.valueLayout, root.path);
                    return (
                        shape !== undefined &&
                        scalarKind(low, shape.layout) !== undefined &&
                        sameLayout(low, shape.layout, expectedLayout)
                    );
                }
                return false;
            }
            if (expectedKind === 'pointer') {
                if (form.kind === 'pointer' && form.lens) return true;
                if (form.kind === 'storage') return true;
                if (form.kind === 'scalar-storage') return false;
                return false;
            }
            return false;
        };

        const hasDirectToken = (argId: string): boolean => {
            if (
                scalarValueAcquires.has(argId) ||
                directAcquires.has(argId) ||
                borrowedDirectAcquires.has(argId) ||
                directIndex.has(argId)
            )
                return true;
            const def = data.definitions.get(argId);
            if (def?.op === 'acquire' || def?.op === 'borrow') {
                const root = data.valueRoots.get(argId);
                if (!root || root.path === null) return false;
                if (addressed.has(root.place)) return true;
                const form = rootParamForm(root.place, '');
                return form !== undefined && form.kind !== 'boxed';
            }
            return false;
        };

        const nextSelected = new Set<string>();
        for (const call of data.calls) {
            if (!selected.has(call.out.id)) continue;
            const target = callTarget(call);
            if (!target) continue;
            const { params } = target;
            let ok = true;
            for (const [index, form] of params.entries()) {
                const argId = call.args[index]!;
                const argLayout = data.valueLayouts.get(argId);
                if (!argLayout) {
                    ok = false;
                    break;
                }
                if (form.kind === 'scalar') {
                    if (
                        !sameLayout(low, argLayout, form.layout) ||
                        scalarKind(low, argLayout) === undefined
                    ) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (form.kind === 'scalar-value') {
                    if (
                        layout(low, argLayout).origin.kind !== 'lens' ||
                        compositeLensLayout(low, argLayout) ||
                        !sameLayout(low, endpoint(low, argLayout), form.valueLayout)
                    ) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (form.kind === 'pointer' && form.lens) {
                    if (
                        layout(low, argLayout).origin.kind !== 'lens' ||
                        compositeLensLayout(low, argLayout) ||
                        !sameLayout(low, endpoint(low, argLayout), form.valueLayout)
                    ) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (form.kind === 'pointer' && !form.lens) {
                    if (!sameLayout(low, argLayout, form.valueLayout)) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (form.kind === 'storage') {
                    if (
                        layout(low, argLayout).origin.kind !== 'lens' ||
                        compositeLensLayout(low, argLayout) ||
                        !sameLayout(low, endpoint(low, argLayout), form.valueLayout) ||
                        !tokenRoot(argId, 'storage', form.valueLayout)
                    ) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (form.kind === 'scalar-storage') {
                    if (
                        layout(low, argLayout).origin.kind !== 'lens' ||
                        compositeLensLayout(low, argLayout) ||
                        !sameLayout(low, endpoint(low, argLayout), form.valueLayout) ||
                        !tokenRoot(argId, 'scalar-storage', form.valueLayout)
                    ) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (form.kind === 'boxed' && form.lens) {
                    if (layout(low, argLayout).origin.kind !== 'lens' || hasDirectToken(argId)) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                if (form.kind === 'boxed' && !form.lens) {
                    if (!sameLayout(low, argLayout, form.layout)) {
                        ok = false;
                        break;
                    }
                    continue;
                }
                ok = false;
                break;
            }
            if (ok) nextSelected.add(call.out.id);
        }

        const scalarAcquires = new Map<string, string>();
        for (const id of scalarWrites?.keys() ?? []) {
            const { place } = data.acquires.get(id)!.slot;
            if (scalarCandidates.has(place)) scalarAcquires.set(id, place);
        }
        const scalarWrittenPlaces = new Set<string>();
        for (const [place, uses] of data.placeUses)
            if (uses.some((use) => use.kind === 'acquire' || use.kind === 'move'))
                scalarWrittenPlaces.add(place);

        const inlineBindSafe = (pattern: IRPattern, layoutId: string): boolean => {
            if (pattern.kind === 'drop' || pattern.kind === 'literal') return true;
            if (pattern.kind !== 'tuple') return false;
            const fields = children(low, layoutId);
            return pattern.items.every((item, n) => {
                if (!item) return false;
                if (item.kind === 'drop' || item.kind === 'literal') return true;
                return (
                    item.kind === 'bind' &&
                    item.slot.path.length === 0 &&
                    !item.slot.permit &&
                    scalarCandidates.has(item.slot.place) &&
                    fields[n] !== undefined
                );
            });
        };
        const inlineValueSafe = (id: string, layoutId: string): boolean => {
            const plan = inlineRecordPlanForLayout(low, layoutId);
            if (!plan || plan.kind !== 'record') return false;
            for (const use of data.valueUses.get(id) ?? []) {
                if (use.deferred) return false;
                if (use.kind === 'discard') continue;
                if (use.kind === 'swapValue') continue;
                if (use.kind === 'bind') {
                    if (!inlineBindSafe(use.instr.pattern, layoutId)) return false;
                    continue;
                }
                if (use.kind === 'other' && use.role === 'construct') continue;
                return false;
            }
            return true;
        };
        const inlineValues = new Set<string>();
        for (const [id, definition] of data.definitions) {
            if (definition.op === 'tuple') {
                const layoutId = data.valueLayouts.get(id);
                if (!layoutId) continue;
                const plan = inlineRecordPlanForLayout(low, layoutId);
                if (!plan || plan.kind !== 'record') continue;
                if (definition.items.length !== plan.fields.length) continue;
                const itemsOk = definition.items.every((item, n) => {
                    const itemLayout = data.valueLayouts.get(item);
                    return (
                        itemLayout !== undefined &&
                        scalarKind(low, itemLayout) !== undefined &&
                        sameLayout(low, plan.fields[n]!.layout, itemLayout)
                    );
                });
                if (itemsOk && inlineValueSafe(id, layoutId)) inlineValues.add(id);
            }
        }
        for (const [id, definition] of data.definitions) {
            if (definition.op !== 'construct') continue;
            const layoutId = data.valueLayouts.get(id);
            if (!layoutId) continue;
            const plan = planForElement(low, layoutId);
            if (!plan || plan.kind !== 'record' || plan.body === undefined) continue;
            if (definition.items.length !== 1) continue;
            const payloadId = definition.items[0]!;
            const payloadDef = data.definitions.get(payloadId);
            const payloadLayout = data.valueLayouts.get(payloadId);
            if (
                !payloadDef ||
                payloadDef.op !== 'tuple' ||
                payloadLayout === undefined ||
                !sameLayout(low, payloadLayout, plan.body) ||
                payloadDef.items.length !== plan.fields.length
            )
                continue;
            const itemsOk = payloadDef.items.every((item, n) => {
                const itemLayout = data.valueLayouts.get(item);
                return (
                    itemLayout !== undefined &&
                    scalarKind(low, itemLayout) !== undefined &&
                    sameLayout(low, plan.fields[n]!.layout, itemLayout)
                );
            });
            const payloadUses = data.valueUses.get(payloadId) ?? [];
            const payloadOnlyConstruct = payloadUses.every(
                (use) =>
                    use.kind === 'discard' || (use.kind === 'other' && use.role === 'construct'),
            );
            if (itemsOk && payloadOnlyConstruct && inlineValueSafe(id, layoutId)) {
                inlineValues.add(id);
                inlineValues.add(payloadId);
            }
        }
        for (const call of data.calls) {
            if (data.deferredCalls.has(call.out.id)) continue;
            if (nativeCallName(low, call) !== 'dup' || call.args.length !== 1) continue;
            const layoutId = data.valueLayouts.get(call.out.id);
            if (!layoutId) continue;
            const plan = planForElement(low, layoutId);
            if (!plan || plan.kind !== 'record') continue;
            if (!directIndex.has(call.args[0]!)) continue;
            if (inlineValueSafe(call.out.id, layoutId)) inlineValues.add(call.out.id);
        }

        const deadSwaps = new Set<string>();
        for (const swap of data.swaps) {
            const uses = data.valueUses.get(swap.out.id) ?? [];
            const dead = uses.every(
                (use) =>
                    !use.deferred &&
                    (use.kind === 'discard' ||
                        (use.kind === 'bind' && use.instr.pattern.kind === 'drop')),
            );
            if (dead) deadSwaps.add(swap.out.id);
        }

        const elidedAcquires = new Set<string>();
        for (const [id, acquire] of data.acquires) {
            if (acquire.slot.path.length !== 0) continue;
            if (data.deferredValues.has(id)) continue;
            const uses = data.valueUses.get(id) ?? [];
            if (!uses.length) continue;
            let safe = true;
            for (const use of uses) {
                if (use.deferred) {
                    safe = false;
                    break;
                }
                if (use.kind === 'discard') continue;
                if (use.kind === 'swapLens' && use.instr.lens === id) continue;
                if (use.kind === 'callArg') {
                    const call = use.instr;
                    const kind = directKind(call);
                    if (kind === 'size' && use.index === 0) continue;
                    if (kind === 'swap' && use.index === 0) continue;
                    if ((kind === 'push' || kind === 'take' || kind === 'move') && use.index === 0)
                        continue;
                    if (directIndex.has(call.out.id) && use.index === 1) continue;
                    if (selected.has(call.out.id)) {
                        const form = callTarget(call)?.params[use.index];
                        if (form && form.kind !== 'boxed' && form.kind !== 'scalar') continue;
                    }
                    if (lensArgAliasSafe(low, call, use.index)) continue;
                }
                if (use.kind === 'borrow' && use.instr.lens === id) {
                    if (borrowReadsOnly(low, data, use.instr)) continue;
                }
                safe = false;
                break;
            }
            if (safe) elidedAcquires.add(id);
        }

        const onlyCallCallee = (uses: readonly ValueUse[], call: CallInstruction): boolean => {
            let callee = false;
            for (const use of uses) {
                if (use.kind === 'discard') continue;
                if (use.kind === 'callee' && use.instr === call) {
                    callee = true;
                    continue;
                }
                return false;
            }
            return callee;
        };
        const skipDefinitions = new Set<string>();
        for (const call of data.calls) {
            if (!selected.has(call.out.id) || call.op !== 'invoke') continue;
            const target = callTarget(call);
            if (!target || target.plan.hasCaptures) continue;
            const calleeId = call.callee;
            const def = data.definitions.get(calleeId);
            if (!def || def.op !== 'make-callable' || def.captures.length) continue;
            if (data.deferredValues.has(calleeId)) continue;
            const uses = data.valueUses.get(calleeId) ?? [];
            if (onlyCallCallee(uses, call)) skipDefinitions.add(calleeId);
        }
        for (const call of data.calls) {
            if (data.deferredCalls.has(call.out.id)) continue;
            const kind = directKind(call);
            const reader = scalarReaderCall(low, call, 0, layoutOf);
            const fieldReader = vectorFieldReaderCall(low, call, layoutOf);
            if (kind === 'none' && !reader && !fieldReader) continue;
            if (call.op !== 'invoke') continue;
            const calleeId = call.callee;
            const def = data.definitions.get(calleeId);
            if (!def || def.op !== 'make-callable' || def.captures.length) continue;
            if (data.deferredValues.has(calleeId)) continue;
            const uses = data.valueUses.get(calleeId) ?? [];
            if (onlyCallCallee(uses, call)) skipDefinitions.add(calleeId);
        }

        const unplannedElements = new Set<string>();
        for (const call of data.calls) {
            const indexed = indexProducer.get(call.out.id) ?? directIndexCall(low, call, layoutOf);
            if (!indexed || !planForElement(low, indexed.element)) continue;
            if (!directIndex.has(call.out.id)) unplannedElements.add(indexed.element);
        }

        return {
            selected,
            addressed,
            scalarValueAcquires,
            directIndex,
            directAcquires,
            elidedAcquires,
            scalarPlaces: scalarCandidates,
            scalarAcquires,
            scalarWrittenPlaces,
            skipDefinitions,
            unplannedElements,
            inlineValues,
            deadSwaps,
            nextSelected,
        };
    };

    let state = computePlan(selectedCalls);
    for (let iteration = 0; iteration < data.calls.length + 4; iteration++) {
        const same =
            state.nextSelected.size === state.selected.size &&
            [...state.nextSelected].every((id) => state.selected.has(id));
        if (same) break;
        state = computePlan(state.nextSelected);
    }

    return {
        directIndex: state.directIndex,
        directAcquires: state.directAcquires,
        elidedAcquires: state.elidedAcquires,
        skipDefinitions: state.skipDefinitions,
        unstablePlaces: unstable,
        inlineValues: state.inlineValues,
        deadSwaps: state.deadSwaps,
        scalarPlaces: state.scalarPlaces,
        scalarWrittenPlaces: state.scalarWrittenPlaces,
        scalarAcquires: state.scalarAcquires,
        addressedPlaces: state.addressed,
        scalarValueAcquires: state.scalarValueAcquires,
        directCalls: state.selected,
        unplannedElements: state.unplannedElements,
    };
}

/**
 * The acquires that do nothing but write a scalar over a whole place, each with the layout that it
 * writes. A code that has a loop keeps such a place in a local, as a loop's own counter is. A write
 * to a cell would leave a new box in it on every pass, which no pass could then reclaim. Code
 * without a loop keeps its cells, and gets nothing here.
 */
function writesInLoopCode(
    low: WasmLowering,
    code: ConcreteCode,
    data: Collected,
): ReadonlyMap<string, string> | undefined {
    const hasLoop = (block: ConcreteBlock): boolean =>
        block.instructions.some((i) => i.op === 'loop' || concreteBlocks(i).some(hasLoop));
    if (!hasLoop(code.body)) return undefined;
    const writes = new Map<string, string>();
    for (const [id, { slot }] of data.acquires) {
        if (slot.path.length || slot.permit || data.deferredValues.has(id)) continue;
        const uses = data.valueUses.get(id) ?? [];
        const consumers = uses.filter((use) => use.kind !== 'discard');
        const [use] = consumers;
        if (consumers.length !== 1 || use?.kind !== 'swapLens') continue;
        if (uses.some(({ deferred }) => deferred)) continue;
        const written = data.valueLayouts.get(use.instr.value),
            old = use.instr.out.layout;
        // What a place that was moved out of holds is unit.
        if (
            written &&
            scalarKind(low, written) &&
            (written === old || layout(low, old).kind === 'unit')
        )
            writes.set(id, written);
    }
    return writes;
}

/**
 * A direct parameter is held as a raw value or address, which a call that is not direct cannot
 * take. Adds to `boxed` every lens parameter passed on to such a call (one whose other arguments
 * ruled it out, say), and returns whether any is new.
 */
export function boxParamsOfBoxedCalls(low: WasmLowering, boxed: Set<string>): boolean {
    const before = boxed.size;
    for (const code of low.program.code) {
        const forms = low.directPlans.get(code.id)?.params;
        if (!forms?.some((form, n) => code.parameters[n]!.lensPlace && form.kind !== 'boxed'))
            continue;
        const data = collect(low, code);
        const { directCalls } = analyzeDirectAccess(low, code, 'direct');
        for (const call of data.calls) {
            if (call.op !== 'invoke' || directCalls.has(call.out.id)) continue;
            for (const arg of call.args) {
                const argLayout = data.valueLayouts.get(arg);
                if (!argLayout || layout(low, argLayout).origin.kind !== 'lens') continue;
                const root = data.valueRoots.get(arg);
                if (!root) continue;
                const n = code.parameters.findIndex((p) => p.lensPlace === root.place);
                const form = forms[n];
                if (!form || form.kind === 'boxed') continue;
                // The address of scalar storage serves as a lens over it as it is.
                if (form.kind === 'scalar-storage' && root.path?.length === 0) continue;
                if (!boxed.has(`${code.id}/${n}`))
                    console.error('BOXED', code.id, n, form.kind, root.path?.length, call.out.id);
                boxed.add(`${code.id}/${n}`);
            }
        }
    }
    return boxed.size > before;
}

/**
 * Selects the element storage plans for the whole program. A candidate plan must be usable by
 * every index over a vector of that element layout; if any code needs a generic element lens or
 * a deferred use, the plan for that element layout is declined and the whole program keeps the
 * boxed layout for it. This is the closed-family check: layouts never mix inline and boxed
 * vectors, and layouts of the same byte size remain distinct.
 */
export function selectStoragePlans(low: WasmLowering): void {
    let candidates = baseElementPlans(low);
    for (;;) {
        low.storagePlans = candidates;
        const failed = new Set<string>();
        for (const code of low.program.code) {
            const plan = analyzeDirectAccess(low, code);
            for (const elementLayout of plan.unplannedElements) failed.add(elementLayout);
        }
        if (!failed.size) break;
        candidates = new Map([...candidates].filter(([layoutId]) => !failed.has(layoutId)));
        if (!candidates.size) break;
    }
    low.storagePlans = candidates;
}
