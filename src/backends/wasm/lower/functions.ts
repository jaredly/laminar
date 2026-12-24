import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteCode,
    type ConcreteInstruction,
    type ConcreteWrapper,
} from '@/src/concrete-ir/concrete-ir.ts';
import { drop, global, load } from '../runtime.ts';
import { call, func, get, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { analyzeDirectAccess } from './access.ts';
import { arenaRegions } from './arena.ts';
import { Builder } from './builder.ts';
import { lowerBlock } from './instructions.ts';
import {
    lensLayout,
    scalarKind,
    scalarRead,
    scalarType,
    tableIndex,
    unit,
    unsupported,
    type WasmLowering,
} from './module.ts';
import { lowerNative } from './natives.ts';
import { bind, endpoint } from './patterns.ts';
import { eligibleScalarPlaces } from './places.ts';
import {
    FunctionState,
    lensValue,
    pointerWord,
    readScalar,
    saveScalarPlace,
    type TailParameter,
} from './state.ts';
import { clone, disposer } from './values.ts';
import { lowerHostWrapper } from './wire.ts';

/** Lowers each concrete code to a function. */
export function addCode(low: WasmLowering): void {
    /**
     * The functions of constants. Each runs once, when the module is instantiated, and its
     * value lives in a global from then on: the arena is rewound to just past these values, so
     * nothing a run does reaches them, and a read is that same pointer.
     */
    const constantUnits = new Set(
        low.program.semantic.program.units.filter((u) => u.constant).map((u) => u.id),
    );
    for (const c of low.program.code) {
        const constant =
            c.function !== undefined && constantUnits.has(c.unit) && c.parameters.length === 0;
        lowerCode(low, c, constant);
    }
}

/** A constant's function only builds its value, so it leaves its own name to the reader. */
function lowerCode(low: WasmLowering, c: ConcreteCode, constant: boolean): void {
    const reader = low.codes.get(c.id)!,
        build = `${reader}_build`;
    if (constant) low.constants.push({ reader, build, pool: `${reader}_pool` });
    const fn = func(constant ? build : reader, c.parameters.length + 1),
        f = new FunctionState(low, fn),
        { b } = f;
    low.module.functions.push(fn);
    const scalarPlaces = eligibleScalarPlaces(low, c);
    f.scalarCandidates = scalarPlaces;
    f.scalarPlaceLayouts = scalarPlaces;
    const access = analyzeDirectAccess(low, c);
    f.directIndex = access.directIndex;
    f.elidedAcquires = access.elidedAcquires;
    f.unstablePlaces = access.unstablePlaces;
    f.inlineValues = access.inlineValues;
    f.deadSwaps = access.deadSwaps;
    f.regions = arenaRegions(low, c, scalarPlaces);
    const selfCall = tailSelfCall(low, c);
    const skipped = new Set<string>(access.skipDefinitions);
    if (selfCall !== undefined) for (const id of skippedTailCallees(c, selfCall)) skipped.add(id);
    if (skipped.size) f.skipInstructions = skipped;
    let tailParameters: TailParameter[] | undefined;
    if (selfCall === undefined) bindParameters(f, c);
    else tailParameters = prepareTailParameters(f, c);
    bindCaptures(f, c);
    const result = b.local();
    // A scalar self-tail loop keeps its outgoing value in a typed local and boxes it once after
    // the loop, so the repeated loop body contains no allocator call.
    const scalarResult =
        selfCall !== undefined && tailParameters !== undefined && scalarKind(low, c.body.layout)
            ? b.local(scalarType(low, c.body.layout))
            : undefined;
    const body =
        selfCall === undefined || tailParameters === undefined
            ? b.into(() => {
                  const value = pointerWord(f, lowerBlock(f, c.body), 'function result');
                  b.emit(set(result, value));
              })
            : [tailLoop(f, c, selfCall, result, scalarResult, tailParameters)];
    b.emit({ op: 'block', args: [], immediate: 'exit', then: body });
    if (scalarResult !== undefined) {
        const layoutId = c.body.layout,
            type = scalarType(low, layoutId),
            box = b.into(() => {
                const pointer = b.materializeScalar(
                    get(scalarResult),
                    type,
                    tableIndex(low, disposer(low, layoutId)),
                );
                b.emit(set(result, pointer));
            });
        // An error exits the loop with no value; keep the old zero pointer instead of boxing it.
        b.emit(iff(global('error'), [set(result, i32(0))], box));
    }
    b.emit(get(result));
}

/**
 * Binds the self-tail-loop parameters. An eligible simple scalar parameter keeps a typed loop
 * local, unboxed once before the loop; the jump updates it. Every other parameter keeps its
 * boxed `pN` local and is bound again on each pass.
 */
function prepareTailParameters(f: FunctionState, c: ConcreteCode): TailParameter[] {
    const { low, b } = f;
    return c.parameters.map((p, n) => {
        const local = `p${n + 1}`;
        const place = !p.lensPlace && p.pattern.kind === 'bind' ? p.pattern.slot.place : undefined;
        if (place !== undefined && p.pattern.kind === 'bind' && p.pattern.slot.path.length === 0) {
            const layout = f.scalarCandidates.get(place);
            if (layout !== undefined) {
                const type = scalarType(low, layout),
                    loopLocal = b.local(type);
                b.emit(set(loopLocal, scalarRead(low, layout, get(local))));
                f.scalarPlaces.set(place, { layout, type, local: loopLocal });
                f.loopScalarPlaces.add(place);
                f.placeTypes.set(place, layout);
                return { kind: 'scalar', local: loopLocal, layout, type };
            }
        }
        return { kind: 'boxed', local };
    });
}

function bindParameters(f: FunctionState, c: ConcreteCode): void {
    c.parameters.forEach((p, n) => {
        const parameter = get(`p${n + 1}`);
        if (p.lensPlace) {
            f.places.set(p.lensPlace, lensValue(parameter));
            f.placeTypes.set(p.lensPlace, endpoint(f.low, p.layout));
        } else bind(f, p.pattern, parameter, p.layout);
    });
}

/** A captured lens is used as it is. Other captures are copied, since the closure may run again. */
function bindCaptures(f: FunctionState, c: ConcreteCode): void {
    const { low, b } = f;
    c.captures.forEach(({ place, layout }, n) => {
        const captured = b.save(load(get('p0'), n * 4));
        const lens = lensLayout(low, layout);
        if (lens) {
            f.places.set(place, lensValue(captured));
            f.placeTypes.set(place, endpoint(low, layout));
        } else if (f.scalarCandidates.has(place)) {
            const placeLayout = f.scalarCandidates.get(place)!;
            saveScalarPlace(f, place, placeLayout, scalarRead(low, placeLayout, captured));
        } else {
            f.places.set(place, lensValue(b.own(call(clone(low, layout), captured))));
            f.placeTypes.set(place, layout);
        }
    });
}

/**
 * The body inside a loop. A self tail call reassigns the parameter locals and jumps back here;
 * the parameters are bound again on every pass, since a pass reuses the frame. Every other way
 * out leaves the loop through `exit`.
 */
function tailLoop(
    f: FunctionState,
    c: ConcreteCode,
    selfCall: string,
    result: string,
    scalarResult: string | undefined,
    parameters: TailParameter[],
): I {
    const { b } = f;
    const label = `tail${b.fn.locals.length}`;
    f.tail = { label, parameters, call: selfCall };
    const body = b.into(() => {
        bindParameters(f, c);
        const got = lowerBlock(f, c.body);
        if (scalarResult === undefined)
            b.emit(set(result, pointerWord(f, got, 'tail-loop result')));
        else if (!c.body.diverges)
            b.emit(set(scalarResult, readScalar(f, got, 'tail-loop result')));
        b.emit(ins('br', [], 'exit'));
    });
    return { op: 'loop', args: [], immediate: label, then: body };
}

/**
 * The output id of the self call this function makes in tail position, if any, or undefined
 * when it makes no loopable one. The call must be the last thing the body does, judged on
 * the lowered block tree with all of its cleanup in place, so a call whose result is used or
 * followed by a drop stays a call. The body is searched through the blocks a `case`,
 * `scope`, or `try` holds, since a recursive call sits in an arm.
 */
function tailSelfCall(low: WasmLowering, c: ConcreteCode): string | undefined {
    if (c.captures.length) return undefined;
    const selfInvoke = (i: ConcreteInstruction): string | undefined => {
        if (i.op !== 'invoke' || i.field !== undefined || i.detached) return undefined;
        const w = low.wrapperDefinitions.get(i.wrapper);
        return w && w.kind === 'invoke' && w.code === c.id ? i.out.id : undefined;
    };
    // A pass of the loop reuses the frame, so nothing may be dropped or ended after the
    // call: such a call stays a call, using stack on each step. The check is on the block
    // that ends in the call, not the function body, whose own cleanup runs only when the
    // base case returns and drops parameters the loop reassigns anyway.
    const walk = (block: ConcreteBlock): string | undefined => {
        const instructions = block.instructions;
        const last = instructions[instructions.length - 1];
        if (last === undefined) return undefined;
        const self = selfInvoke(last);
        if (self !== undefined) return block.cleanup.length ? undefined : self;
        // The call may sit in an arm of a final `case`, `scope`, or `try`.
        for (const child of concreteBlocks(last)) {
            const found = walk(child);
            if (found !== undefined) return found;
        }
        return undefined;
    };
    return walk(c.body);
}

/**
 * The `make-callable` definitions that exist only to be the callee of a rewritten self tail call.
 * The jump never reads the callee, so constructing it would allocate a closure record every pass.
 * A definition with captures or any other use stays.
 */
function skippedTailCallees(c: ConcreteCode, selfCall: string): Set<string> {
    const find = (
        block: ConcreteBlock,
        predicate: (i: ConcreteInstruction) => boolean,
    ): ConcreteInstruction | undefined => {
        for (const i of block.instructions) {
            if (predicate(i)) return i;
            for (const nested of concreteBlocks(i)) {
                const found = find(nested, predicate);
                if (found) return found;
            }
        }
        return undefined;
    };
    const invoke = find(c.body, (i) => i.op === 'invoke' && i.out.id === selfCall);
    if (!invoke || invoke.op !== 'invoke') return new Set();
    const callee = invoke.callee;
    const maker = find(c.body, (i) => i.op === 'make-callable' && i.out.id === callee);
    if (!maker || maker.op !== 'make-callable' || maker.captures.length) return new Set();
    return countValueUses(c.body, callee) === 1 ? new Set([callee]) : new Set();
}

/**
 * Counts the executable, non-cleanup uses of a value id in a concrete block, excluding its
 * definition. A cleanup `discard` does not count: an omitted definition is already absent from the
 * value table, so discarding it is a no-op.
 */
function countValueUses(block: ConcreteBlock, id: string): number {
    let count = 0;
    const walk = (one: ConcreteBlock): void => {
        for (const i of one.instructions) visit(i);
    };
    const visit = (i: ConcreteInstruction): void => {
        if (i.op === 'bind') {
            if (i.value === id) count++;
            return;
        }
        if (i.op === 'borrow' || i.op === 'trap') return;
        if (i.op === 'scope') {
            walk(i.body);
            return;
        }
        if (i.op === 'aslens') {
            if (i.initial === id) count++;
            walk(i.cleanup);
            return;
        }
        if (i.op === 'try') {
            walk(i.body);
            walk(i.handler);
            return;
        }
        if (i.op === 'case' || i.op === 'case-focus') {
            if (i.value === id) count++;
            for (const arm of i.cases) walk(arm.body);
            return;
        }
        const value = i as unknown as {
            args?: string[];
            callee?: string;
            value?: string;
            lens?: string;
            items?: string[];
            parts?: { value: string }[];
            captures?: { value: string }[];
        };
        if (value.callee === id) count++;
        if (value.value === id) count++;
        if (value.lens === id) count++;
        for (const arg of value.args ?? []) if (arg === id) count++;
        for (const item of value.items ?? []) if (item === id) count++;
        for (const part of value.parts ?? []) if (part.value === id) count++;
        for (const capture of value.captures ?? []) if (capture.value === id) count++;
    };
    walk(block);
    return count;
}

/** Lowers each wrapper to a function that takes an environment before its arguments. */
export function addWrappers(low: WasmLowering): void {
    for (const w of low.program.wrappers) lowerWrapper(low, w);
}

function lowerWrapper(low: WasmLowering, w: ConcreteWrapper): void {
    const abi = low.abis.get(w.abi)!,
        fn = func(low.wrappers.get(w.id)!, abi.arguments.length + 1),
        b = new Builder(fn);
    low.module.functions.push(fn);
    const args = abi.arguments.map((_, n) => get(`p${n + 1}`));
    if (w.kind === 'invoke') b.emit(call(low.codes.get(w.code)!, get('p0'), ...args));
    else if (w.kind === 'native')
        b.emit(lowerNative(low, b, w.definition, args, abi.arguments, abi.result));
    else if (w.kind === 'dispose') {
        w.captures.forEach((id, n) =>
            b.emit(drop(call(disposer(low, id), load(get('p0'), n * 4)))),
        );
        b.emit(unit);
    } else if (w.kind === 'adapt-lens-result')
        b.emit(call(low.wrappers.get(w.source)!, get('p0'), ...args));
    else if (w.kind === 'host') {
        if (!low.options.boundary) unsupported('Hosted platform operations');
        b.emit(lowerHostWrapper(low, b, w, abi, args));
    } else unsupported('Hosted platform operations');
}
