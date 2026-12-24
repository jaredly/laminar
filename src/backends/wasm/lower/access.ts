import type {
    ConcreteBlock,
    ConcreteCode,
    ConcreteInstruction,
    ConcreteWrapper,
    LayoutOrigin,
} from '@/src/concrete-ir/concrete-ir.ts';
import {
    positions,
    type Cleanup,
    type IRPattern,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import { children, element, layout, scalarKind, type WasmLowering } from './module.ts';
import { endpoint } from './patterns.ts';
import { resolveNative } from './natives.ts';
import type { DirectIndexPlan } from './state.ts';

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
        if (!sameLayout(low, endpoint(low, argLayout), reader.paramReadLayout)) return undefined;
    }
    return reader;
}

/** Two concrete layouts with the same physical shape, compared by identity and recorded origin. */
export function sameLayout(low: WasmLowering, a: string, b: string): boolean {
    if (a === b) return true;
    const la = layout(low, a),
        lb = layout(low, b);
    if (la.kind !== lb.kind) return false;
    return originText(la.origin) === originText(lb.origin);
}

const originText = (origin: LayoutOrigin): string => JSON.stringify(origin);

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
    let current = startLayout;
    const offsets: number[] = [];
    for (const raw of path) {
        const n = raw as number;
        const l = layout(low, current);
        if (!dataShape(low, current)) return undefined;
        if (l.kind === 'record') {
            const fields = children(low, current);
            if (!Number.isInteger(n) || n < 0 || n >= fields.length) return undefined;
            offsets.push(n * 4);
            current = fields[n]!;
        } else if (l.kind === 'union') {
            if (l.fields.length !== 1 || n !== 0) return undefined;
            const field = l.fields[0] as { layout?: string } | undefined;
            if (!field?.layout) return undefined;
            offsets.push(4);
            current = field.layout;
        } else return undefined;
    }
    return { offsets, layout: current };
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
        first = layoutOf(i.args[0]!),
        second = layoutOf(i.args[1]!),
        vectorLens = layoutOf(i.args[2]!);
    if (!out || !first || !second || !vectorLens) return false;
    if (layout(low, out).kind !== 'unit') return false;
    if (layout(low, first).kind !== 'i64' || layout(low, second).kind !== 'i64') return false;
    const vector = lensVector(low, vectorLens);
    if (!vector) return false;
    return scalarKind(low, element(low, vector)) !== undefined;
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

export type DirectAccessPlan = {
    readonly directIndex: ReadonlyMap<string, DirectIndexPlan>;
    readonly elidedAcquires: ReadonlySet<string>;
    readonly skipDefinitions: ReadonlySet<string>;
    readonly unstablePlaces: ReadonlySet<string>;
};

type ValueUse =
    | { kind: 'borrow'; instr: BorrowInstruction; deferred: boolean }
    | { kind: 'swapLens'; instr: SwapInstruction; deferred: boolean }
    | { kind: 'swapValue'; instr: SwapInstruction; deferred: boolean }
    | { kind: 'callArg'; instr: CallInstruction; index: number; deferred: boolean }
    | { kind: 'callee'; instr: CallInstruction; deferred: boolean }
    | { kind: 'discard'; deferred: boolean }
    | { kind: 'result'; deferred: boolean }
    | { kind: 'bind'; deferred: boolean }
    | { kind: 'other'; role: string; deferred: boolean };

type PlaceUse =
    | { kind: 'acquire'; instr: AcquireInstruction; deferred: boolean }
    | { kind: 'move'; instr: MoveInstruction; deferred: boolean }
    | { kind: 'read'; instr: ScalarReadInstruction; deferred: boolean }
    | { kind: 'drop-place' | 'end' | 'restored'; deferred: boolean }
    | { kind: 'give'; deferred: boolean }
    | { kind: 'aslens-hold'; deferred: boolean }
    | { kind: 'aslens-backing'; deferred: boolean }
    | { kind: 'other'; role: string; deferred: boolean };

type LoanUse =
    | { kind: 'release'; deferred: boolean }
    | { kind: 'give'; deferred: boolean }
    | { kind: 'other'; role: string; deferred: boolean };

type Provenance = { place: string; path: number[] };

type Collected = {
    valueLayouts: Map<string, string>;
    placeLayouts: Map<string, string>;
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
            for (const nested of nestedBlocks(i)) walk(nested);
        }
    };
    walk(code.body);
    return layouts;
}

function nestedBlocks(i: ConcreteInstruction): ConcreteBlock[] {
    switch (i.op) {
        case 'scope':
            return [i.body];
        case 'aslens':
            return [i.cleanup];
        case 'try':
            return [i.body, i.handler];
        case 'case':
        case 'case-focus':
            return i.cases.map((arm) => arm.body);
        default:
            return [];
    }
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

function collect(low: WasmLowering, code: ConcreteCode): Collected {
    const valueLayouts = collectValueLayouts(code);
    const result: Collected = {
        valueLayouts,
        placeLayouts: new Map(),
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

    const seedPattern = (pattern: IRPattern, layoutId: string): void => {
        const places: { place: string; layout: string }[] = [];
        patternPlaces(low, pattern, layoutId, places);
        for (const p of places) result.placeLayouts.set(p.place, p.layout);
    };

    code.parameters.forEach((p) => {
        if (p.lensPlace) {
            result.placeLayouts.set(p.lensPlace, endpoint(low, p.layout));
            result.lensPlaces.add(p.lensPlace);
        } else seedPattern(p.pattern, p.layout);
    });
    code.captures.forEach((capture) => {
        if (layout(low, capture.layout).origin.kind === 'lens') {
            result.placeLayouts.set(capture.place, endpoint(low, capture.layout));
            result.lensPlaces.add(capture.place);
        } else result.placeLayouts.set(capture.place, capture.layout);
    });

    const walkCleanup = (steps: readonly (Cleanup | UnwindStep)[], deferred: boolean): void => {
        for (const step of steps) {
            if (step.kind === 'drop-place')
                usePlace(step.slot.place, { kind: 'drop-place', deferred });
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
            case 'acquire': {
                usePlace(i.slot.place, { kind: 'acquire', instr: i, deferred });
                result.acquires.set(i.out.id, i);
                result.lensProvenance.set(i.out.id, {
                    place: i.slot.place,
                    path: positions(i.slot.path),
                });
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
            case 'scope':
                walkBlock(i.body, deferred);
                break;
            case 'aslens':
                useValue(i.initial, { kind: 'other', role: 'aslens', deferred });
                usePlace(i.backing, { kind: 'aslens-backing', deferred });
                result.placeLayouts.set(i.backing, valueLayouts.get(i.initial) ?? i.cleanup.layout);
                result.lensPlaces.add(i.backing);
                result.lensProvenance.set(i.out.id, { place: i.backing, path: [] });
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
                walkCleanup(i.unwind ?? [], deferred);
                break;
            }
            case 'case': {
                useValue(i.value, { kind: 'other', role: 'case', deferred });
                for (const arm of i.cases) {
                    seedPattern(arm.pattern, valueLayouts.get(i.value) ?? '');
                    walkCleanup(arm.setup ?? [], deferred);
                    walkBlock(arm.body, deferred);
                    walkCleanup(arm.restored ?? [], deferred);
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
                break;
            case 'throw':
                useValue(i.value, { kind: 'other', role: 'throw', deferred });
                walkCleanup(i.unwind ?? [], deferred);
                break;
            case 'trap':
                break;
            case 'bind': {
                useValue(i.value, { kind: 'bind', deferred });
                const valueLayout = valueLayouts.get(i.value);
                if (valueLayout) seedPattern(i.pattern, valueLayout);
                break;
            }
            case 'borrow': {
                useValue(i.lens, { kind: 'borrow', instr: i, deferred });
                const loan = low.loans.get(i.loan);
                const lensLayout = valueLayouts.get(i.lens);
                if (loan && lensLayout) {
                    result.placeLayouts.set(loan.place, endpoint(low, lensLayout));
                    result.lensPlaces.add(loan.place);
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

const isScalarReadMapping = (
    low: WasmLowering,
    elementLayout: string,
    outLayout: string,
    path: readonly unknown[],
): boolean => {
    const mapped = staticPath(low, elementLayout, path);
    if (!mapped) return false;
    if (!sameLayout(low, mapped.layout, outLayout)) return false;
    return scalarKind(low, mapped.layout) !== undefined;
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
                    if (i.slot.place === place) return false;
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
                case 'scope':
                    if (!walk(i.body)) return false;
                    break;
                case 'try':
                    if (!walk(i.body) || !walk(i.handler)) return false;
                    break;
                case 'case': {
                    for (const arm of i.cases) {
                        if (bindsPlace(arm.pattern)) return false;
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

export function analyzeDirectAccess(low: WasmLowering, code: ConcreteCode): DirectAccessPlan {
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
    const directCallCache = new Map<string, 'size' | 'swap' | 'index' | 'none'>();
    const directKind = (i: CallInstruction): 'size' | 'swap' | 'index' | 'none' => {
        const cached = directCallCache.get(i.out.id);
        if (cached) return cached;
        let kind: 'size' | 'swap' | 'index' | 'none' = 'none';
        if (!data.deferredCalls.has(i.out.id)) {
            if (directSizeCall(low, i, layoutOf)) kind = 'size';
            else if (directSwapElementsCall(low, i, layoutOf)) kind = 'swap';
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
                        (kind === 'swap' && use.index === 2) ||
                        indexed ||
                        scalarReaderCall(low, use.instr, use.index, layoutOf) !== undefined);
                if (!direct) escapeValue(id);
            } else if (
                use.kind === 'result' ||
                use.kind === 'bind' ||
                (use.kind === 'other' &&
                    [
                        'case-focus',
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

    const directIndex = new Map<string, DirectIndexPlan>();
    for (const i of data.calls) {
        if (data.deferredCalls.has(i.out.id) || data.deferredValues.has(i.out.id)) continue;
        const indexed = indexProducer.get(i.out.id);
        if (!indexed) continue;
        const parent = i.args[1]!,
            index = i.args[0]!;
        if (!data.acquires.has(parent)) continue;
        const elem = indexed.element;
        let ok = true;
        for (const use of data.valueUses.get(i.out.id) ?? []) {
            if (use.deferred) {
                ok = false;
                break;
            }
            if (use.kind === 'discard') continue;
            if (use.kind === 'borrow') {
                if (
                    !borrowReadsOnly(low, data, use.instr, (read, path) => {
                        const out = data.valueLayouts.get(read.instr.out.id);
                        return out !== undefined && isScalarReadMapping(low, elem, out, path);
                    })
                ) {
                    ok = false;
                    break;
                }
                continue;
            }
            if (use.kind === 'swapLens' && use.instr.lens === i.out.id) {
                if (!scalarKind(low, elem)) {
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
            if (use.kind === 'callArg' && use.index === 0 && use.instr.args.length === 1) {
                const reader = scalarReaderCall(low, use.instr, 0, layoutOf);
                if (reader) {
                    if (!sameLayout(low, elem, reader.paramReadLayout)) {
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
                if (!scalarKind(low, elem) || !outLayout || !sameLayout(low, elem, outLayout)) {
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
    }

    // Elements passed to a small direct reader are handled after its own code is analyzed; until
    // then a lens argument to a known safe reader may alias the caller's own lens.
    const aliasSafeCache = new Map<string, boolean>();
    const lensArgAliasSafe = (call: CallInstruction, argIndex: number): boolean => {
        if (scalarReaderCall(low, call, argIndex, layoutOf)) return true;
        if (call.op !== 'invoke') return false;
        const wrapper = callWrapperOf(low, call);
        if (!wrapper || wrapper.kind !== 'invoke') return false;
        const callee = codeById(low).get(wrapper.code);
        if (!callee || call.args.length !== callee.parameters.length) return false;
        const parameter = callee.parameters[argIndex];
        if (!parameter?.lensPlace) return false;
        if (layout(low, parameter.layout).origin.kind !== 'lens') return false;
        const key = `${callee.id}\0${parameter.lensPlace}`;
        let safe = aliasSafeCache.get(key);
        if (safe === undefined) {
            safe = lensParamAliasSafe(callee, parameter.lensPlace);
            aliasSafeCache.set(key, safe);
        }
        return safe;
    };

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
                if (kind === 'swap' && use.index === 2) continue;
                if (directIndex.has(call.out.id) && use.index === 1) continue;
                if (lensArgAliasSafe(call, use.index)) continue;
            }
            if (use.kind === 'borrow' && use.instr.lens === id) {
                if (borrowReadsOnly(low, data, use.instr)) continue;
            }
            safe = false;
            break;
        }
        if (safe) elidedAcquires.add(id);
    }

    const skipDefinitions = new Set<string>();
    for (const call of data.calls) {
        if (data.deferredCalls.has(call.out.id)) continue;
        const kind = directKind(call);
        const reader = scalarReaderCall(low, call, 0, layoutOf);
        if (kind !== 'size' && kind !== 'swap' && !reader) continue;
        if (call.op !== 'invoke') continue;
        const calleeId = call.callee;
        const def = data.definitions.get(calleeId);
        if (!def || def.op !== 'make-callable' || def.captures.length) continue;
        if (data.deferredValues.has(calleeId)) continue;
        const uses = data.valueUses.get(calleeId) ?? [];
        if (uses.length === 1 && uses[0]!.kind === 'callee' && uses[0]!.instr === call)
            skipDefinitions.add(calleeId);
    }

    return { directIndex, elidedAcquires, skipDefinitions, unstablePlaces: unstable };
}
