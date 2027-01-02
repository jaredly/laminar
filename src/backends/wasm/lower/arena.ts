import { loopElements, loopSource } from '@/src/backend/lowering-frame.ts';
import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteCode,
    type ConcreteInstruction,
} from '@/src/concrete-ir/concrete-ir.ts';
import { armPatterns, type IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { global, globalSet, op } from '../runtime.ts';
import { get, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import type { Builder } from './builder.ts';
import {
    children,
    isWasmScalarKind,
    layout,
    scalarType,
    unsupported,
    type WasmLowering,
} from './module.ts';
import { endpoint } from './patterns.ts';
import { readScalar, scalarValue, type FunctionState } from './state.ts';
import { vectorPlan } from './storage.ts';
import { rewindBuilders } from './string-builders.ts';

/**
 * Interprocedural memory-effect summaries for concrete code, used to prove that a discarded
 * call cannot retain references into a reclaimed arena region.
 *
 * A summary records which parameters a function may write through (directly, through a lens or
 * aggregate derived from them, or through a callee), which parameters its return value may
 * alias, and whether it has an effect the proof does not model. Writes into allocations the
 * function itself makes are not parameter mutations: taint only flows from parameters and from
 * values read out of parameter-rooted storage.
 */
export type EffectSummary = {
    readonly mutated: ReadonlySet<number>;
    readonly externalWrite: boolean;
    readonly returnParams: ReadonlySet<number>;
    readonly returnExternal: boolean;
    readonly unsafe: boolean;
};

type Taint = { readonly params: ReadonlySet<number>; readonly external: boolean };

const noTaint = (): Taint => ({ params: new Set(), external: false });
const isNoTaint = (t: Taint): boolean => t.params.size === 0 && !t.external;
const unionTaint = (a: Taint | undefined, b: Taint | undefined): Taint => {
    if (!a || isNoTaint(a)) return b ?? noTaint();
    if (!b || isNoTaint(b)) return a;
    const params = new Set<number>(a.params);
    for (const p of b.params) params.add(p);
    return { params, external: a.external || b.external };
};
type AnalysisState = {
    low: WasmLowering;
    valueLayouts: ReadonlyMap<string, string>;
    valueTaint: Map<string, Taint>;
    placeTaint: Map<string, Taint>;
    placeLayouts: Map<string, string>;
    loanTaint: Map<string, Taint>;
    lensRoots: Map<string, Set<string>>;
    mutated: Set<number>;
    externalWrite: boolean;
    unsafe: boolean;
    /** Set where one pass of a loop is analyzed, and not a whole code. */
    pass?: {
        /** Places that hold something older than the pass. */
        readonly olderPlaces: ReadonlySet<string>;
        /**
         * Lenses that the pass made on a place, and the loans of them. Ending one runs nothing, and
         * writes only the lens itself, which goes with the pass.
         */
        readonly plainLenses: Set<string>;
        readonly plainLoans: Set<string>;
    };
};

const pointerLayout = (low: WasmLowering, id: string | undefined): boolean => {
    if (!id) return true;
    const kind = layout(low, id).kind;
    return !isWasmScalarKind(kind) && kind !== 'unit';
};

/** A layout whose values are plain scalars, or tuples/records/planned vectors of them. */
export function plainScalarLayout(low: WasmLowering, id: string): boolean {
    const active = new Set<string>();
    const visit = (current: string): boolean => {
        if (active.has(current)) return false;
        active.add(current);
        try {
            const l = layout(low, current);
            const kind = l.kind;
            if (isWasmScalarKind(kind) || kind === 'unit') return true;
            if (kind === 'record') {
                if (l.origin.kind !== 'data' && l.origin.kind !== 'aggregate') return false;
                return l.fields.every((f) => f.kind === 'value' && visit(f.layout));
            }
            if (kind === 'vector') {
                const plan = vectorPlan(low, current);
                return !!plan && plan.fields.every((f) => visit(f.layout));
            }
            return false;
        } finally {
            active.delete(current);
        }
    };
    return visit(id);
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

const mergeValueTaint = (state: AnalysisState, id: string, taint: Taint): void => {
    state.valueTaint.set(id, unionTaint(state.valueTaint.get(id), taint));
};
const mergePlaceTaint = (state: AnalysisState, place: string, taint: Taint): void => {
    if (isNoTaint(taint)) return;
    state.placeTaint.set(place, unionTaint(state.placeTaint.get(place), taint));
};
const mergeLoanTaint = (state: AnalysisState, loan: string, taint: Taint): void => {
    if (isNoTaint(taint)) return;
    state.loanTaint.set(loan, unionTaint(state.loanTaint.get(loan), taint));
};

const markWrite = (state: AnalysisState, taint: Taint): void => {
    for (const p of taint.params) state.mutated.add(p);
    if (taint.external) state.externalWrite = true;
};

const valueLayout = (state: AnalysisState, id: string): string | undefined =>
    state.valueLayouts.get(id);

const taintOfValue = (state: AnalysisState, id: string): Taint => {
    const layoutId = valueLayout(state, id);
    if (!pointerLayout(state.low, layoutId)) return noTaint();
    return state.valueTaint.get(id) ?? noTaint();
};

const rootsOfValue = (state: AnalysisState, id: string): Set<string> =>
    state.lensRoots.get(id) ?? new Set();

function mergeRoots(state: AnalysisState, id: string, roots: Iterable<string>): void {
    const existing = state.lensRoots.get(id);
    const target = existing ?? new Set<string>();
    for (const root of roots) target.add(root);
    if (target.size) state.lensRoots.set(id, target);
}

const bindPattern = (
    state: AnalysisState,
    pattern: IRPattern,
    layoutId: string,
    taint: Taint,
): void => {
    switch (pattern.kind) {
        case 'bind': {
            const place = pattern.slot.place;
            if (state.pass?.olderPlaces.has(place)) state.externalWrite = true;
            if (pattern.slot.path.length !== 0) return;
            state.placeLayouts.set(place, layoutId);
            if (pointerLayout(state.low, layoutId)) mergePlaceTaint(state, place, taint);
            break;
        }
        case 'tuple':
            children(state.low, layoutId).forEach((child, n) => {
                if (pattern.items[n]) bindPattern(state, pattern.items[n]!, child, taint);
            });
            break;
        case 'constructor':
        case 'variant': {
            const field = layout(state.low, layoutId).fields.find((f) => f.name === pattern.name);
            const variantId = field && 'layout' in field && field.layout ? field.layout : undefined;
            if (!variantId) return;
            if (pattern.items.length === 1) bindPattern(state, pattern.items[0]!, variantId, taint);
            else
                children(state.low, variantId).forEach((child, n) => {
                    if (pattern.items[n]) bindPattern(state, pattern.items[n]!, child, taint);
                });
            break;
        }
        case 'others':
            bindPattern(state, pattern.inner, layoutId, taint);
            break;
        case 'drop':
            if (pointerLayout(state.low, layoutId)) markWrite(state, taint);
            break;
        default:
            break;
    }
};

const cleanup = (
    state: AnalysisState,
    steps: readonly { kind: string; slot?: { place: string }; value?: string; loan?: string }[],
): void => {
    for (const step of steps) {
        if (step.kind === 'drop-place' && step.slot) {
            const place = step.slot.place;
            const layoutId = state.placeLayouts.get(place);
            if (pointerLayout(state.low, layoutId))
                markWrite(state, state.placeTaint.get(place) ?? noTaint());
        } else if (step.kind === 'end' && step.slot) {
            markWrite(state, state.placeTaint.get(step.slot.place) ?? noTaint());
        } else if (step.kind === 'release' && step.loan) {
            if (state.pass?.plainLoans.has(step.loan)) continue;
            markWrite(state, state.loanTaint.get(step.loan) ?? noTaint());
        } else if (step.kind === 'discard' && step.value) {
            if (state.pass?.plainLenses.has(step.value)) continue;
            if (pointerLayout(state.low, valueLayout(state, step.value)))
                markWrite(state, taintOfValue(state, step.value));
        }
    }
};

const PURE_NATIVES = new Set([
    'charList',
    'stringByteCount',
    'stringCharCount',
    'stringSplit',
    'stringJoin',
    'stringStripPrefix',
    'stringToUtf8',
    'stringFromUtf8',
    'stringBuilderNew',
    'stringBuilderAppend',
    'stringBuilderTake',
    'stringBuilderByteCount',
    'stringCompare',
    '[::]',
    '[:push:]',
    'array',
    'size',
    '[]',
    'slice',
    'dup',
    'fst',
    'swapElements',
    '[:pop:]',
    '[:reverse:]',
    'vectorPush',
    'vectorTakeLast',
    'vectorMove',
    'heapsize',
    '+',
    '-',
    '*',
    '/',
    '%',
    '~-',
    '<',
    '>',
    '<=',
    '>=',
    '==',
    '!=',
    'assertEqual',
    'assert',
    'panic',
    'not',
    'intMin',
    'intMax',
    'toFloat',
    'floatToBits',
    'floatFromBits',
    'u64MulHigh',
    'charCode',
    'charFromCode',
    'round',
    'floor',
    'ceil',
    'trunc',
    'sqrt',
    'sin',
    'cos',
    'toU8',
    'toU32',
    'toU64',
    'toInt',
    'bitAnd',
    'bitOr',
    'bitXor',
    'bitNot',
    'bitShiftLeft',
    'bitShiftRight',
    'bitRotateLeft',
    'bitRotateRight',
]);
const FRESH_OUTPUT_NATIVES = new Set([
    'charList',
    'stringSplit',
    'stringJoin',
    'stringStripPrefix',
    '[::]',
    'array',
]);
/** What these give is made of copied bytes, so it can reach nothing that they were given. */
const COPIED_OUTPUT_NATIVES = new Set([
    'stringToUtf8',
    'stringFromUtf8',
    'stringBuilderNew',
    'stringBuilderTake',
]);
const READ_LENS_NATIVES = new Set(['[]', 'slice', 'fst']);
const SCALAR_RESULT_NATIVES = new Set([
    'size',
    'stringByteCount',
    'stringCompare',
    'stringCharCount',
    'heapsize',
    '+',
    '-',
    '*',
    '/',
    '%',
    '~-',
    '<',
    '>',
    '<=',
    '>=',
    '==',
    '!=',
    'not',
    'intMin',
    'intMax',
    'toFloat',
    'floatToBits',
    'floatFromBits',
    'u64MulHigh',
    'charCode',
    'charFromCode',
    'round',
    'floor',
    'ceil',
    'trunc',
    'sqrt',
    'sin',
    'cos',
    'toU8',
    'toU32',
    'toU64',
    'toInt',
    'bitAnd',
    'bitOr',
    'bitXor',
    'bitNot',
    'bitShiftLeft',
    'bitShiftRight',
    'bitRotateLeft',
    'bitRotateRight',
    'assert',
    'assertEqual',
    'panic',
    'swapElements',
    // An append can leave a new buffer in an older builder. That is not a write here, since a
    // rewind keeps such a buffer: see `rewindBuilders`.
    'stringBuilderAppend',
    'stringBuilderByteCount',
]);

type CodeLookup = {
    readonly byId: ReadonlyMap<string, ConcreteCode>;
    readonly summary: (id: string) => EffectSummary | undefined;
};

function applyCall(
    state: AnalysisState,
    lookup: CodeLookup,
    codeId: string,
    args: readonly string[],
    outId: string,
    outLayout: string,
): void {
    const callee = lookup.byId.get(codeId);
    const summary = lookup.summary(codeId);
    if (!callee || !summary || callee.captures.length > 0) {
        state.unsafe = true;
        return;
    }
    if (summary.unsafe) state.unsafe = true;
    args.forEach((arg, index) => {
        if (summary.mutated.has(index)) markWrite(state, taintOfValue(state, arg));
    });
    if (summary.externalWrite) state.externalWrite = true;
    if (pointerLayout(state.low, outLayout)) {
        let taint = noTaint();
        for (const index of summary.returnParams) {
            if (args[index]) taint = unionTaint(taint, taintOfValue(state, args[index]!));
        }
        if (summary.returnExternal)
            taint = unionTaint(taint, { params: new Set(), external: true });
        mergeValueTaint(state, outId, taint);
    }
}

function nativeEffect(
    state: AnalysisState,
    name: string,
    ins: ConcreteInstruction & { out?: { id: string; layout: string }; args?: readonly string[] },
): void {
    if (!ins.out) return;
    const outId = ins.out.id,
        outLayout = ins.out.layout;
    const args = ins.args ?? [];
    if (!PURE_NATIVES.has(name)) {
        state.unsafe = true;
        return;
    }
    if (
        name === 'swapElements' ||
        name === 'vectorPush' ||
        name === 'vectorMove' ||
        name === '[:push:]'
    ) {
        const arg = args[0];
        let taint = noTaint();
        if (arg) {
            taint = taintOfValue(state, arg);
            markWrite(state, taint);
            for (const root of rootsOfValue(state, arg)) mergePlaceTaint(state, root, taint);
        }
        if (name === '[:push:]') {
            for (const value of args) taint = unionTaint(taint, taintOfValue(state, value));
            if (pointerLayout(state.low, outLayout)) mergeValueTaint(state, outId, taint);
            if (arg) mergeRoots(state, outId, rootsOfValue(state, arg));
        }
        return;
    }
    if (SCALAR_RESULT_NATIVES.has(name) || COPIED_OUTPUT_NATIVES.has(name)) return;
    if (FRESH_OUTPUT_NATIVES.has(name)) {
        let taint = noTaint();
        for (const arg of args) taint = unionTaint(taint, taintOfValue(state, arg));
        if (name === 'array' && args[1]) taint = unionTaint(taint, taintOfValue(state, args[1]!));
        if (pointerLayout(state.low, outLayout)) mergeValueTaint(state, outId, taint);
        return;
    }
    if (READ_LENS_NATIVES.has(name)) {
        let taint = noTaint();
        let roots = new Set<string>();
        for (const arg of args) {
            taint = unionTaint(taint, taintOfValue(state, arg));
            for (const root of rootsOfValue(state, arg)) roots.add(root);
        }
        mergeValueTaint(state, outId, taint);
        mergeRoots(state, outId, roots);
        if (name === '[]') state.pass?.plainLenses.add(outId);
        return;
    }
    if (name === '[:pop:]' || name === 'vectorTakeLast' || name === '[:reverse:]') {
        const taint = taintOfValue(state, args[0]!);
        // All that a pop writes is the length, which can reach nothing that the pass made.
        if (!state.pass || name === '[:reverse:]') markWrite(state, taint);
        if (pointerLayout(state.low, outLayout)) mergeValueTaint(state, outId, taint);
        return;
    }
    if (name === 'dup') {
        const arg = args[0];
        if (arg && pointerLayout(state.low, outLayout)) {
            mergeValueTaint(state, outId, taintOfValue(state, arg));
            mergeRoots(state, outId, rootsOfValue(state, arg));
        }
        return;
    }
    state.unsafe = true;
}

const emptyState = (
    low: WasmLowering,
    valueLayouts: ReadonlyMap<string, string>,
): AnalysisState => ({
    low,
    valueLayouts,
    valueTaint: new Map(),
    placeTaint: new Map(),
    placeLayouts: new Map(),
    loanTaint: new Map(),
    lensRoots: new Map(),
    mutated: new Set(),
    externalWrite: false,
    unsafe: false,
});

function analysisState(
    low: WasmLowering,
    code: ConcreteCode,
    valueLayouts: Map<string, string>,
): AnalysisState {
    const state = emptyState(low, valueLayouts);
    state.unsafe = code.captures.length > 0;
    const seedParam = (i: number, p: ConcreteCode['parameters'][number]): void => {
        if (p.lensPlace) {
            const place = p.lensPlace;
            state.placeLayouts.set(place, endpointLayout(low, p.layout));
            const taint: Taint = { params: new Set([i]), external: false };
            state.placeTaint.set(place, taint);
            return;
        }
        const places: { place: string; layout: string }[] = [];
        patternPlaces(low, p.pattern, p.layout, places);
        for (const { place, layout: layoutId } of places) {
            state.placeLayouts.set(place, layoutId);
            if (pointerLayout(low, layoutId))
                state.placeTaint.set(place, { params: new Set([i]), external: false });
        }
    };
    code.parameters.forEach((p, i) => seedParam(i, p));
    for (const capture of code.captures) {
        const lens = layout(low, capture.layout).origin.kind === 'lens';
        const layoutId = lens ? endpointLayout(low, capture.layout) : capture.layout;
        state.placeLayouts.set(capture.place, layoutId);
        if (lens || pointerLayout(low, layoutId))
            state.placeTaint.set(capture.place, { params: new Set(), external: true });
    }
    return state;
}

const endpointLayout = (low: WasmLowering, id: string): string => endpoint(low, id);

function collectValueLayouts(
    body: ConcreteBlock,
    layouts = new Map<string, string>(),
): Map<string, string> {
    const walk = (block: ConcreteBlock): void => {
        for (const i of block.instructions) {
            const out =
                'out' in i ? (i as { out?: { id: string; layout?: string } }).out : undefined;
            if (out?.layout) layouts.set(out.id, out.layout);
            if (i.op === 'try') layouts.set(i.caught.id, i.caught.layout);
            if (i.op === 'loop' && i.each)
                for (const { id, layout } of loopElements(i.each)) layouts.set(id, layout);
            for (const nested of concreteBlocks(i)) walk(nested);
        }
    };
    walk(body);
    return layouts;
}

/** How much is known of what may alias what. */
function aliasCount(state: AnalysisState): number {
    let count = 0;
    for (const taints of [state.valueTaint, state.placeTaint, state.loanTaint])
        for (const { params, external } of taints.values()) count += params.size + Number(external);
    for (const roots of state.lensRoots.values()) count += roots.size;
    return count;
}

function analyzeBlock(state: AnalysisState, block: ConcreteBlock, lookup: CodeLookup): Taint {
    for (const i of block.instructions) analyzeInstruction(state, i, lookup);
    const resultLayout = valueLayout(state, block.result);
    const resultTaint =
        resultLayout && pointerLayout(state.low, resultLayout)
            ? taintOfValue(state, block.result)
            : noTaint();
    cleanup(state, block.cleanup as never);
    // A flow result with cleanup becomes a deferred restoration callback in lowering.
    if (
        block.cleanup.length &&
        resultLayout &&
        layout(state.low, resultLayout).origin.kind === 'lens'
    )
        state.unsafe = true;
    return resultTaint;
}

function analyzeInstruction(
    state: AnalysisState,
    i: ConcreteInstruction,
    lookup: CodeLookup,
): void {
    const { low } = state;
    const out = 'out' in i ? (i as { out?: { id: string; layout: string } }).out : undefined;
    const outLayout = out?.layout;
    const setOut = (taint: Taint, roots?: Iterable<string>): void => {
        if (out && pointerLayout(low, outLayout)) mergeValueTaint(state, out.id, taint);
        if (out && roots) mergeRoots(state, out.id, roots);
    };
    switch (i.op) {
        case 'constant':
        case 'trap':
            break;
        case 'string':
            break;
        case 'tuple':
        case 'construct': {
            let taint = noTaint();
            for (const item of i.items) taint = unionTaint(taint, taintOfValue(state, item));
            setOut(taint);
            break;
        }
        case 'lens-tuple':
        case 'lens-construct': {
            let taint = noTaint();
            const roots = new Set<string>();
            for (const item of i.items) {
                taint = unionTaint(taint, taintOfValue(state, item));
                for (const root of rootsOfValue(state, item)) roots.add(root);
            }
            setOut(taint, roots);
            break;
        }
        case 'bind': {
            const layoutId = valueLayout(state, i.value) ?? '';
            bindPattern(state, i.pattern, layoutId, taintOfValue(state, i.value));
            break;
        }
        case 'borrow': {
            const taint = taintOfValue(state, i.lens);
            if (state.pass?.plainLenses.has(i.lens)) state.pass.plainLoans.add(i.loan);
            mergeLoanTaint(state, i.loan, taint);
            const loan = low.loans.get(i.loan);
            if (loan) {
                const owners = (loan as { owners?: { place: string }[] }).owners ?? [];
                for (const owner of owners) mergePlaceTaint(state, owner.place, taint);
                const place = (loan as { place?: string }).place;
                if (place) mergePlaceTaint(state, place, taint);
            }
            break;
        }
        case 'move': {
            const place = i.slot.place;
            const taint = state.placeTaint.get(place) ?? noTaint();
            if (pointerLayout(low, state.placeLayouts.get(place))) markWrite(state, taint);
            if (out && pointerLayout(low, outLayout)) mergeValueTaint(state, out.id, taint);
            break;
        }
        case 'acquire': {
            const place = i.slot.place;
            const taint = state.placeTaint.get(place) ?? noTaint();
            setOut(taint, [place]);
            state.pass?.plainLenses.add(i.out.id);
            break;
        }
        case 'scalar-read':
        case 'copy-read':
        case 'borrow-read': {
            const place = i.slot.place;
            const taint = state.placeTaint.get(place) ?? noTaint();
            if (out && pointerLayout(low, outLayout)) mergeValueTaint(state, out.id, taint);
            break;
        }
        case 'swap': {
            const lensTaint = taintOfValue(state, i.lens);
            markWrite(state, lensTaint);
            const stored = taintOfValue(state, i.value);
            for (const root of rootsOfValue(state, i.lens)) mergePlaceTaint(state, root, stored);
            if (out && pointerLayout(low, outLayout)) mergeValueTaint(state, out.id, lensTaint);
            break;
        }
        case 'give': {
            const taint =
                'loan' in i.from
                    ? (state.loanTaint.get(i.from.loan) ?? noTaint())
                    : (state.placeTaint.get(i.from.place) ?? noTaint());
            setOut(taint);
            break;
        }
        case 'scope': {
            const result = analyzeBlock(state, i.body, lookup);
            setOut(result);
            break;
        }
        case 'loop': {
            // A later pass may read what an earlier one wrote, so what each value may alias has to
            // settle. It only ever grows.
            let known: number;
            do {
                known = aliasCount(state);
                if (i.each) {
                    const source = loopSource(i.each);
                    // What a move loop takes out of a table is a value, and no lens.
                    const lent = i.each.kind === 'list' || !i.each.take;
                    for (const { id } of loopElements(i.each)) {
                        if (lent) state.pass?.plainLenses.add(id);
                        mergeValueTaint(state, id, taintOfValue(state, source));
                        if (lent) mergeRoots(state, id, rootsOfValue(state, source));
                    }
                }
                analyzeBlock(state, i.body, lookup);
            } while (aliasCount(state) !== known);
            break;
        }
        case 'aslens':
            state.unsafe = true;
            break;
        case 'case': {
            const subjectLayout = valueLayout(state, i.value) ?? '';
            const subjectTaint = taintOfValue(state, i.value);
            let resultTaint = noTaint();
            for (const arm of i.cases) {
                for (const p of armPatterns(arm.pattern))
                    bindPattern(state, p, subjectLayout, subjectTaint);
                cleanup(state, (arm.setup ?? []) as never);
                resultTaint = unionTaint(resultTaint, analyzeBlock(state, arm.body, lookup));
                cleanup(state, (arm.restored ?? []) as never);
            }
            setOut(resultTaint);
            break;
        }
        case 'case-focus':
            state.unsafe = true;
            for (const arm of i.cases) {
                cleanup(state, (arm.setup ?? []) as never);
                analyzeBlock(state, arm.body, lookup);
                cleanup(state, (arm.restored ?? []) as never);
            }
            break;
        case 'try':
            state.unsafe = true;
            analyzeBlock(state, i.body, lookup);
            analyzeBlock(state, i.handler, lookup);
            break;
        case 'throw':
            state.unsafe = true;
            break;
        case 'make-callable': {
            let taint = noTaint();
            for (const capture of i.captures)
                taint = unionTaint(taint, taintOfValue(state, capture.value));
            setOut(taint);
            break;
        }
        case 'native':
        case 'invoke': {
            if (!i.wrapper) {
                state.unsafe = true;
                break;
            }
            let wrapper = low.wrapperDefinitions.get(i.wrapper);
            // This gives what it wraps copies of some arguments, and drops others after the call.
            while (wrapper?.kind === 'adapt-borrows') {
                for (const n of wrapper.dropped) markWrite(state, taintOfValue(state, i.args[n]!));
                wrapper = low.wrapperDefinitions.get(wrapper.source);
            }
            if (wrapper?.kind === 'native') {
                nativeEffect(
                    state,
                    wrapper.definition.startsWith('native/')
                        ? wrapper.definition.slice(7)
                        : wrapper.definition,
                    i,
                );
                break;
            }
            if (wrapper?.kind === 'invoke') {
                if (!out) {
                    state.unsafe = true;
                    break;
                }
                applyCall(state, lookup, wrapper.code, i.args, out.id, outLayout!);
                break;
            }
            state.unsafe = true;
            break;
        }
        default:
            state.unsafe = true;
            break;
    }
}

const summaryCache = new WeakMap<WasmLowering, Map<string, EffectSummary>>();

/** Computes the fixed-point effect summaries for every concrete code of a module. */
export function effectSummaries(low: WasmLowering): ReadonlyMap<string, EffectSummary> {
    const cached = summaryCache.get(low);
    if (cached) return cached;
    const byId = new Map(low.program.code.map((c) => [c.id, c]));
    const valueLayouts = new Map<string, Map<string, string>>();
    for (const code of low.program.code) valueLayouts.set(code.id, collectValueLayouts(code.body));
    const summaries = new Map<
        string,
        {
            mutated: Set<number>;
            externalWrite: boolean;
            returnParams: Set<number>;
            returnExternal: boolean;
            unsafe: boolean;
        }
    >();
    for (const code of low.program.code)
        summaries.set(code.id, {
            mutated: new Set(),
            externalWrite: false,
            returnParams: new Set(),
            returnExternal: false,
            unsafe: false,
        });
    const lookup: CodeLookup = {
        byId,
        summary: (id) => {
            const s = summaries.get(id);
            if (!s) return undefined;
            return {
                mutated: s.mutated,
                externalWrite: s.externalWrite,
                returnParams: s.returnParams,
                returnExternal: s.returnExternal,
                unsafe: s.unsafe,
            };
        },
    };
    let converged = false;
    for (let iteration = 0; iteration <= low.program.code.length * 2 + 4; iteration++) {
        let changed = false;
        for (const code of low.program.code) {
            const state = analysisState(low, code, valueLayouts.get(code.id)!);
            const resultTaint = analyzeBlock(state, code.body, lookup);
            const previous = summaries.get(code.id)!;
            const next = {
                mutated: new Set([...previous.mutated, ...state.mutated]),
                externalWrite: previous.externalWrite || state.externalWrite,
                returnParams: new Set([...previous.returnParams, ...resultTaint.params]),
                returnExternal: previous.returnExternal || resultTaint.external,
                unsafe: previous.unsafe || state.unsafe,
            };
            if (
                next.mutated.size !== previous.mutated.size ||
                next.externalWrite !== previous.externalWrite ||
                next.returnParams.size !== previous.returnParams.size ||
                next.returnExternal !== previous.returnExternal ||
                next.unsafe !== previous.unsafe
            )
                changed = true;
            summaries.set(code.id, next);
        }
        if (!changed) {
            converged = true;
            break;
        }
    }
    if (!converged) {
        // Fail closed if the summary fixed point did not stabilize: no region can trust a call.
        for (const code of low.program.code) {
            const s = summaries.get(code.id)!;
            s.unsafe = true;
            s.externalWrite = true;
            for (let index = 0; index < code.parameters.length; index++) s.mutated.add(index);
            for (let index = 0; index < code.parameters.length; index++) s.returnParams.add(index);
            s.returnExternal = true;
        }
    }
    const result = new Map<string, EffectSummary>();
    for (const [id, s] of summaries)
        result.set(id, {
            mutated: s.mutated,
            externalWrite: s.externalWrite,
            returnParams: s.returnParams,
            returnExternal: s.returnExternal,
            unsafe: s.unsafe,
        });
    summaryCache.set(low, result);
    return result;
}

// ---- Provable discarded-call regions -----------------------------------------------------

export type ArenaRegion = {
    readonly block: ConcreteBlock;
    /** First instruction of the region in `block`. */
    readonly startIndex: number;
    /** Last instruction of the region in `block` (the extraction scope). */
    readonly endIndex: number;
    /** Scalar value ids defined in the region and read after it, extracted before rewind. */
    readonly liveScalars: readonly string[];
};

export type ArenaRegionPlan = {
    /** Regions whose mark is emitted before the instruction at the index. */
    readonly starts: ReadonlyMap<ConcreteBlock, ReadonlyMap<number, ArenaRegion>>;
    /** Regions whose rewind is emitted after the instruction at the index. */
    readonly ends: ReadonlyMap<ConcreteBlock, ReadonlyMap<number, ArenaRegion>>;
};

export const emptyRegionPlan = (): ArenaRegionPlan => ({ starts: new Map(), ends: new Map() });

type UseSite =
    | { kind: 'value'; id: string; instr: ConcreteInstruction }
    | { kind: 'value'; id: string; block: ConcreteBlock; part: 'cleanup' | 'result' }
    | { kind: 'place'; place: string; instr: ConcreteInstruction }
    | { kind: 'place'; place: string; block: ConcreteBlock; part: 'cleanup' }
    | { kind: 'loan'; loan: string; instr: ConcreteInstruction }
    | { kind: 'loan'; loan: string; block: ConcreteBlock; part: 'cleanup' };

const cleanupUses = (
    owner: ConcreteInstruction | ConcreteBlock,
    steps: readonly { kind: string; slot?: { place: string }; value?: string; loan?: string }[],
): UseSite[] => {
    const out: UseSite[] = [];
    const instr = 'op' in owner ? owner : undefined;
    const block = instr ? undefined : (owner as ConcreteBlock);
    for (const step of steps) {
        const add = (
            site:
                | { kind: 'value'; id: string }
                | { kind: 'place'; place: string }
                | { kind: 'loan'; loan: string },
        ): void => {
            if (instr) out.push({ ...site, instr } as UseSite);
            else out.push({ ...site, block: block!, part: 'cleanup' } as UseSite);
        };
        if (
            (step.kind === 'drop-place' || step.kind === 'end' || step.kind === 'restored') &&
            step.slot
        )
            add({ kind: 'place', place: step.slot.place });
        else if (step.kind === 'release' && step.loan) add({ kind: 'loan', loan: step.loan });
        else if (step.kind === 'discard' && step.value) add({ kind: 'value', id: step.value });
    }
    return out;
};

const instructionUses = (i: ConcreteInstruction): UseSite[] => {
    const out: UseSite[] = [];
    const value = (id: string): void => {
        out.push({ kind: 'value', id, instr: i });
    };
    const place = (name: string): void => {
        out.push({ kind: 'place', place: name, instr: i });
    };
    const loan = (id: string): void => {
        out.push({ kind: 'loan', loan: id, instr: i });
    };
    switch (i.op) {
        case 'string':
            for (const part of i.parts) value(part.value);
            break;
        case 'tuple':
        case 'construct':
        case 'lens-tuple':
        case 'lens-construct':
            for (const item of i.items) value(item);
            break;
        case 'bind':
            value(i.value);
            break;
        case 'borrow':
            value(i.lens);
            break;
        case 'move':
            place(i.slot.place);
            break;
        case 'scalar-read':
        case 'copy-read':
        case 'borrow-read':
        case 'acquire':
            place(i.slot.place);
            break;
        case 'swap':
            value(i.lens);
            value(i.value);
            break;
        case 'give':
            if ('loan' in i.from) loan(i.from.loan);
            else place(i.from.place);
            break;
        case 'make-callable':
            for (const capture of i.captures) value(capture.value);
            break;
        case 'native':
            for (const arg of i.args) value(arg);
            if (i.unwind) out.push(...cleanupUses(i, i.unwind as never));
            break;
        case 'invoke':
            value(i.callee);
            for (const arg of i.args) value(arg);
            if (i.unwind) out.push(...cleanupUses(i, i.unwind as never));
            break;
        case 'case':
            value(i.value);
            for (const arm of i.cases) {
                out.push(...cleanupUses(arm.body, (arm.setup ?? []) as never));
                out.push(...cleanupUses(arm.body, (arm.restored ?? []) as never));
            }
            break;
        case 'case-focus':
            value(i.value);
            for (const arm of i.cases) {
                out.push(...cleanupUses(arm.body, (arm.setup ?? []) as never));
                out.push(...cleanupUses(arm.body, (arm.restored ?? []) as never));
            }
            break;
        case 'aslens':
            value(i.initial);
            place(i.backing);
            for (const hold of i.holds ?? []) place(hold.place);
            break;
        case 'loop':
            if (i.each) value(loopSource(i.each));
            break;
        case 'throw':
            value(i.value);
            break;
        default:
            break;
    }
    return out;
};

function collectAllUses(code: ConcreteCode): UseSite[] {
    const out: UseSite[] = [];
    const walk = (block: ConcreteBlock): void => {
        for (const i of block.instructions) {
            out.push(...instructionUses(i));
            for (const nested of concreteBlocks(i)) walk(nested);
        }
        out.push({ kind: 'value', id: block.result, block, part: 'result' });
        out.push(...cleanupUses(block, block.cleanup as never));
    };
    walk(code.body);
    return out;
}

type SpanDefs = {
    readonly instrs: Set<ConcreteInstruction>;
    readonly blocks: Set<ConcreteBlock>;
    readonly values: Set<string>;
    readonly places: Set<string>;
    readonly loans: Set<string>;
};

const patternBoundPlaces = (pattern: IRPattern, out: Set<string>): void => {
    switch (pattern.kind) {
        case 'bind':
            if (pattern.slot.path.length === 0) out.add(pattern.slot.place);
            break;
        case 'tuple':
            for (const item of pattern.items) if (item) patternBoundPlaces(item, out);
            break;
        case 'constructor':
        case 'variant':
            for (const item of pattern.items) patternBoundPlaces(item, out);
            break;
        case 'others':
            patternBoundPlaces(pattern.inner, out);
            break;
        default:
            break;
    }
};

function collectSpanDefs(
    low: WasmLowering,
    block: ConcreteBlock,
    start: number,
    end: number,
): SpanDefs {
    const defs: SpanDefs = {
        instrs: new Set(),
        blocks: new Set(),
        values: new Set(),
        places: new Set(),
        loans: new Set(),
    };
    const visitInstr = (i: ConcreteInstruction): void => {
        if (defs.instrs.has(i)) return;
        defs.instrs.add(i);
        const out = 'out' in i ? (i as { out?: { id: string } }).out : undefined;
        if (out) defs.values.add(out.id);
        if (i.op === 'bind') patternBoundPlaces(i.pattern, defs.places);
        else if (i.op === 'borrow') {
            defs.loans.add(i.loan);
            const loan = low.loans.get(i.loan);
            if (loan) {
                const owners = (loan as { owners?: { place: string }[] }).owners ?? [];
                for (const owner of owners) defs.places.add(owner.place);
                const place = (loan as { place?: string }).place;
                if (place) defs.places.add(place);
            }
        } else if (i.op === 'aslens') defs.places.add(i.backing);
        else if (i.op === 'loop' && i.each)
            for (const { id } of loopElements(i.each)) defs.values.add(id);
        for (const nested of concreteBlocks(i)) {
            defs.blocks.add(nested);
            visitBlock(nested);
        }
    };
    const visitBlock = (nested: ConcreteBlock): void => {
        for (const i of nested.instructions) visitInstr(i);
    };
    for (let index = start; index <= end; index++) visitInstr(block.instructions[index]!);
    return defs;
}

const isInside = (site: UseSite, defs: SpanDefs): boolean =>
    'instr' in site ? defs.instrs.has(site.instr) : defs.blocks.has(site.block);

const scalarKindOf = (low: WasmLowering, id: string | undefined): string | undefined => {
    if (!id) return undefined;
    try {
        const kind = layout(low, id).kind;
        return isWasmScalarKind(kind) ? kind : undefined;
    } catch {
        return undefined;
    }
};
const isUnitLayout = (low: WasmLowering, id: string | undefined): boolean => {
    if (!id) return false;
    try {
        return layout(low, id).kind === 'unit';
    } catch {
        return false;
    }
};

const SAFE_SCOPE_OPS = new Set([
    'bind',
    'scalar-read',
    'copy-read',
    'constant',
    'tuple',
    'construct',
    'scope',
]);

const SAFE_SETUP_OPS = new Set([
    'acquire',
    'make-callable',
    'constant',
    'scalar-read',
    'copy-read',
    // What it reads was made before the region, and only the call uses it.
    'borrow-read',
]);

type RegionCheck = {
    readonly low: WasmLowering;
    readonly code: ConcreteCode;
    readonly scalarCandidates: ReadonlyMap<string, string>;
    readonly valueLayouts: ReadonlyMap<string, string>;
    readonly uses: readonly UseSite[];
    readonly summaries: ReadonlyMap<string, EffectSummary>;
};

/**
 * Checks every instruction and cleanup in an extraction scope (recursively), requiring that
 * it only operates on values and places created inside the region (or pre-existing scalars) and
 * contains no call, write, branch or deferred lens work.
 */
function checkExtractionBlock(
    check: RegionCheck,
    block: ConcreteBlock,
    defs: SpanDefs,
    insideUses: readonly UseSite[],
): boolean {
    const { low, valueLayouts, scalarCandidates } = check;
    for (const i of block.instructions) {
        if (i.op === 'scope') {
            if (!checkExtractionBlock(check, i.body, defs, insideUses)) return false;
            continue;
        }
        if (!SAFE_SCOPE_OPS.has(i.op)) return false;
        for (const site of instructionUses(i)) {
            if (site.kind === 'value') {
                if (defs.values.has(site.id)) continue;
                const layoutId = valueLayouts.get(site.id);
                if (scalarKindOf(low, layoutId) || isUnitLayout(low, layoutId)) continue;
                return false;
            }
            if (site.kind === 'place') {
                if (defs.places.has(site.place)) continue;
                if (
                    (i.op === 'scalar-read' || i.op === 'copy-read') &&
                    scalarCandidates.has(site.place)
                )
                    continue;
                return false;
            }
            return false;
        }
    }
    for (const step of block.cleanup as readonly {
        kind: string;
        slot?: { place: string };
        value?: string;
        loan?: string;
    }[]) {
        if (step.kind === 'restored') {
            if (step.slot && !defs.places.has(step.slot.place)) return false;
            continue;
        }
        if (step.kind === 'drop-place' || step.kind === 'end') {
            if (!step.slot || !defs.places.has(step.slot.place)) return false;
            continue;
        }
        if (step.kind === 'discard') {
            if (!step.value) return false;
            if (defs.values.has(step.value)) continue;
            const layoutId = valueLayouts.get(step.value);
            if (scalarKindOf(low, layoutId) || isUnitLayout(low, layoutId)) continue;
            return false;
        }
        if (step.kind === 'release') {
            if (!step.loan || !defs.loans.has(step.loan)) return false;
            continue;
        }
        return false;
    }
    // Block result: scalar or unit, and built inside this scope.
    const resultLayout = block.layout;
    if (!(scalarKindOf(low, resultLayout) || isUnitLayout(low, resultLayout))) return false;
    return true;
}

function callTargetSummary(
    check: RegionCheck,
    i: Extract<ConcreteInstruction, { op: 'invoke' }>,
): { codeId: string; summary: EffectSummary } | undefined {
    if (!i.wrapper || i.field !== undefined) return undefined;
    const wrapper = check.low.wrapperDefinitions.get(i.wrapper);
    if (!wrapper || wrapper.kind !== 'invoke') return undefined;
    const summary = check.summaries.get(wrapper.code);
    if (!summary) return undefined;
    return { codeId: wrapper.code, summary };
}

function collectBoundPlacesOutside(
    low: WasmLowering,
    code: ConcreteCode,
    defs: SpanDefs,
): Set<string> {
    const out = new Set<string>();
    for (const p of code.parameters) {
        if (p.lensPlace) out.add(p.lensPlace);
        else patternBoundPlaces(p.pattern, out);
    }
    for (const capture of code.captures) out.add(capture.place);
    const visitPattern = (pattern: IRPattern): void => patternBoundPlaces(pattern, out);
    const walk = (block: ConcreteBlock): void => {
        for (const i of block.instructions) {
            if (!defs.instrs.has(i)) {
                if (i.op === 'bind') visitPattern(i.pattern);
                else if (i.op === 'borrow') {
                    const loan = low.loans.get(i.loan);
                    if (loan) {
                        const owners = (loan as { owners?: { place: string }[] }).owners ?? [];
                        for (const owner of owners) out.add(owner.place);
                        const place = (loan as { place?: string }).place;
                        if (place) out.add(place);
                    }
                } else if (i.op === 'aslens') out.add(i.backing);
                else if (i.op === 'case' || i.op === 'case-focus') {
                    for (const arm of i.cases) {
                        armPatterns(arm.pattern).forEach(visitPattern);
                        if ('place' in arm && typeof arm.place === 'string') out.add(arm.place);
                    }
                }
            }
            for (const nested of concreteBlocks(i)) walk(nested);
        }
    };
    walk(code.body);
    return out;
}

function safeCallee(
    check: RegionCheck,
    invoked: Extract<ConcreteInstruction, { op: 'invoke' }>,
): ConcreteCode | undefined {
    const { low } = check;
    const target = callTargetSummary(check, invoked);
    if (!target) return undefined;
    const { codeId, summary } = target;
    const calleeCode = low.program.code.find((c) => c.id === codeId);
    if (!calleeCode || calleeCode.captures.length > 0) return undefined;
    if (
        summary.unsafe ||
        summary.externalWrite ||
        summary.mutated.size ||
        summary.returnParams.size ||
        summary.returnExternal
    )
        return undefined;
    if (calleeCode.parameters.length !== invoked.args.length) return undefined;
    for (const parameter of calleeCode.parameters) {
        if (parameter.lensPlace) {
            if (!plainScalarLayout(low, endpoint(low, parameter.layout))) return undefined;
        } else if (!plainScalarLayout(low, parameter.layout)) return undefined;
    }
    if (!plainScalarLayout(low, calleeCode.body.layout)) return undefined;
    return calleeCode;
}

function survivorScalars(check: RegionCheck, defs: SpanDefs): string[] | undefined {
    const { low, valueLayouts, scalarCandidates, uses } = check;
    const liveScalars: string[] = [];
    for (const site of uses) {
        if (isInside(site, defs)) continue;
        if (site.kind === 'value') {
            if (!defs.values.has(site.id)) continue;
            if (!('instr' in site) && site.part === 'cleanup') return undefined;
            const layoutId = valueLayouts.get(site.id);
            if (isUnitLayout(low, layoutId)) continue;
            if (!scalarKindOf(low, layoutId)) return undefined;
            if (!liveScalars.includes(site.id)) liveScalars.push(site.id);
            continue;
        }
        if (site.kind === 'place') {
            if (!defs.places.has(site.place)) continue;
            if (!('instr' in site) && site.part === 'cleanup') return undefined;
            if (!scalarCandidates.has(site.place)) return undefined;
            continue;
        }
        if (site.kind === 'loan') {
            if (defs.loans.has(site.loan)) return undefined;
        }
    }
    return liveScalars;
}

function candidateIsSafe(
    check: RegionCheck,
    block: ConcreteBlock,
    start: number,
    invokeIndex: number,
    scopeIndex: number,
): ArenaRegion | undefined {
    const { low, uses } = check;
    const invoked = block.instructions[invokeIndex]!;
    if (invoked.op !== 'invoke') return undefined;
    const scope = block.instructions[scopeIndex]!;
    if (scope.op !== 'scope') return undefined;
    if (!(scalarKindOf(low, scope.out.layout) || isUnitLayout(low, scope.out.layout)))
        return undefined;
    if (!(scalarKindOf(low, scope.body.layout) || isUnitLayout(low, scope.body.layout)))
        return undefined;

    // Shape: safe setup prefix, one direct plain invoke, one extracting scope.
    for (let index = start; index < invokeIndex; index++) {
        const i = block.instructions[index]!;
        if (!SAFE_SETUP_OPS.has(i.op)) return undefined;
        if (i.op === 'acquire' && i.slot.path.length !== 0) return undefined;
        if (i.op === 'make-callable' && i.captures.length !== 0) return undefined;
        if (i.op === 'acquire') {
            // The acquired lens is a reborrow of an existing location; it must not outlive the region.
            const out = i.out;
            if (!out) return undefined;
        }
    }
    if (!safeCallee(check, invoked)) return undefined;

    const defs = collectSpanDefs(low, block, start, scopeIndex);
    if (!defs.instrs.has(invoked) || !defs.instrs.has(scope)) return undefined;
    const outsidePlaces = collectBoundPlacesOutside(low, check.code, defs);
    for (const place of defs.places) if (outsidePlaces.has(place)) return undefined;

    // The extraction scope must consume the invoke result, and only operate on fresh values.
    if (
        !uses.some(
            (site) => site.kind === 'value' && site.id === invoked.out.id && isInside(site, defs),
        )
    )
        return undefined;
    if (!checkExtractionBlock(check, scope.body, defs, [])) return undefined;

    const liveScalars = survivorScalars(check, defs);
    if (!liveScalars) return undefined;
    return { block, startIndex: start, endIndex: scopeIndex, liveScalars };
}

function findRegionsInCode(
    low: WasmLowering,
    code: ConcreteCode,
    scalarCandidates: ReadonlyMap<string, string>,
    summaries: ReadonlyMap<string, EffectSummary>,
): ArenaRegion[] {
    const valueLayouts = collectValueLayouts(code.body);
    const uses = collectAllUses(code);
    const check: RegionCheck = { low, code, scalarCandidates, valueLayouts, uses, summaries };
    const regions: ArenaRegion[] = [];
    const selected = new Set<ConcreteInstruction>();

    const walk = (block: ConcreteBlock): void => {
        for (let index = 0; index < block.instructions.length; index++) {
            const i = block.instructions[index]!;
            if (selected.has(i)) continue;
            if (i.op === 'invoke') {
                const scopeIndex = index + 1;
                const scope = block.instructions[scopeIndex];
                if (scope?.op === 'scope') {
                    let start = index;
                    while (start > 0) {
                        const previous = block.instructions[start - 1]!;
                        if (!SAFE_SETUP_OPS.has(previous.op) || selected.has(previous)) break;
                        if (previous.op === 'acquire' && previous.slot.path.length !== 0) break;
                        if (previous.op === 'make-callable' && previous.captures.length !== 0)
                            break;
                        start--;
                    }
                    const region = candidateIsSafe(check, block, start, index, scopeIndex);
                    if (region) {
                        regions.push(region);
                        for (let at = start; at <= scopeIndex; at++)
                            selected.add(block.instructions[at]!);
                        index = scopeIndex;
                        continue;
                    }
                }
            }
            // Do not search inside try handlers / aslens cleanup: those are error or deferred paths.
            if (i.op === 'scope' || i.op === 'case' || i.op === 'loop') {
                for (const nested of concreteBlocks(i)) walk(nested);
            }
        }
    };
    walk(code.body);
    return regions;
}

const regionCache = new WeakMap<WasmLowering, Map<string, ArenaRegionPlan>>();

/** Finds provable discard regions for one concrete code. */
export function arenaRegions(
    low: WasmLowering,
    code: ConcreteCode,
    scalarCandidates: ReadonlyMap<string, string>,
): ArenaRegionPlan {
    let cache = regionCache.get(low);
    if (!cache) regionCache.set(low, (cache = new Map()));
    const cached = cache.get(code.id);
    if (cached) return cached;
    const summaries = effectSummaries(low);
    const regions = findRegionsInCode(low, code, scalarCandidates, summaries);
    const starts = new Map<ConcreteBlock, Map<number, ArenaRegion>>();
    const ends = new Map<ConcreteBlock, Map<number, ArenaRegion>>();
    for (const region of regions) {
        let s = starts.get(region.block);
        if (!s) starts.set(region.block, (s = new Map()));
        s.set(region.startIndex, region);
        let e = ends.get(region.block);
        if (!e) ends.set(region.block, (e = new Map()));
        e.set(region.endIndex, region);
    }
    const plan: ArenaRegionPlan = { starts, ends };
    cache.set(code.id, plan);
    return plan;
}

/**
 * Whether what a pass of a loop allocates is garbage as soon as the pass ends. A pass gives nothing
 * but its `Bool`, and what it binds ends with it, so only a pointer that it wrote into older storage
 * could reach what it made. The scalar places are locals, which hold no pointer. What a loop is
 * given is older than the pass, whether it is lent where it is or moved out of a table. A slot of
 * a table holds a box, so a write to it always leaves new storage behind, which keeps the pass.
 */
export function passIsDiscarded(
    f: FunctionState,
    { body: pass, each: given }: Extract<ConcreteInstruction, { op: 'loop' }>,
): boolean {
    const { low } = f;
    const elements = given ? loopElements(given) : [];
    const lent = given?.kind === 'list' || !given?.take;
    if (pass.diverges || !scalarKindOf(low, pass.layout)) return false;
    const layouts = collectValueLayouts(pass, new Map(f.types));
    for (const { id, layout } of elements) layouts.set(id, layout);
    const state = emptyState(low, layouts);
    const older: Taint = { params: new Set(), external: true };
    const places = new Set([...f.places.keys(), ...f.directPlaces.keys()]);
    state.pass = {
        olderPlaces: places,
        plainLenses: new Set(lent ? elements.map(({ id }) => id) : []),
        plainLoans: new Set(),
    };
    state.placeLayouts = new Map(f.placeTypes);
    for (const place of places) state.placeTaint.set(place, older);
    for (const loan of [...f.loans.keys(), ...f.directLoans.keys()])
        state.loanTaint.set(loan, older);
    for (const id of f.values.keys()) state.valueTaint.set(id, older);
    for (const { id } of elements) state.valueTaint.set(id, older);
    const summaries = effectSummaries(low);
    analyzeBlock(state, pass, {
        byId: new Map(low.program.code.map((code) => [code.id, code])),
        summary: (id) => summaries.get(id),
    });
    return !state.unsafe && !state.externalWrite;
}

// ---- Lowering hooks ----------------------------------------------------------------------

/** Saves the arena cursor before the first instruction of a proven discard region. */
export function beginArenaRegion(f: FunctionState, _region: ArenaRegion): void {
    const mark = f.arenaMarkLocal();
    f.b.emit(set(mark, global('heap')));
}

/** Overwrites the bytes from `from` to `end`, which were given back. */
export function poisonReclaimed(b: Builder, from: I, end: I): I[] {
    const tmp = b.local();
    const label = `scrub${b.fn.locals.length}`;
    const body: I[] = [
        ins('br_if', [op('i32.ge_u', get(tmp), end)], label + 'end'),
        ins('i32.store8', [get(tmp), i32(0xa5)]),
        set(tmp, op('i32.add', get(tmp), i32(1))),
        ins('br', [], label),
    ];
    const loop: I = { op: 'loop', args: [], immediate: label, then: body };
    return [set(tmp, from), { op: 'block', args: [], immediate: label + 'end', then: [loop] }];
}

/**
 * Emits the rewind after the extraction scope, once all logical cleanup inside the region has
 * run. Live scalars are first read into raw locals, so no pointer into the reclaimed range
 * survives. An error path has already branched around this point; the guard also leaves the
 * arena alone if an error is somehow still pending. Test builds poison the reclaimed bytes.
 */
export function endArenaRegion(f: FunctionState, region: ArenaRegion): void {
    const { low, b } = f;
    for (const id of region.liveScalars) {
        const held = f.values.get(id);
        if (!held || held.kind === 'scalar' || held.kind === 'unit') continue;
        if (held.kind !== 'boxed') {
            unsupported(`Arena region result ${id} is not a scalar`);
            continue;
        }
        const layoutId = held.layout,
            type = scalarType(low, layoutId);
        const raw = b.save(readScalar(f, held, 'arena region result'), type);
        f.values.set(id, scalarValue(layoutId, type, raw));
    }
    rewindArena(f, f.arenaMarkLocal());
}

/**
 * Gives back what was allocated since `mark` was saved, unless an error is pending. Where a builder
 * that is older than the mark has grown since, its buffer and what is below it stay.
 */
export function rewindArena({ low, b }: FunctionState, mark: string): void {
    const rewind: I[] = [];
    let start = get(mark);
    if (low.builders) {
        const kept = b.local();
        rewind.push(set(kept, rewindBuilders(low, start)));
        start = get(kept);
    }
    if (low.options.poisonReclaimed) rewind.push(...poisonReclaimed(b, start, global('heap')));
    rewind.push(globalSet('heap', start));
    b.emit(iff(op('i32.eqz', global('error')), rewind));
}
