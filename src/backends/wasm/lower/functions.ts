import { loopSource } from '@/src/backend/lowering-frame.ts';
import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteCode,
    type ConcreteInstruction,
    type ConcreteWrapper,
} from '@/src/concrete-ir/concrete-ir.ts';
import { inlineField, loadField, scalarAccessOf } from '../layout.ts';
import { drop, global, store } from '../runtime.ts';
import {
    call,
    f64,
    func,
    get,
    i32,
    i64,
    iff,
    ins,
    set,
    type Instruction as I,
    type ValueType,
    type WasmFunction,
} from '../syntax.ts';
import { analyzeDirectAccess, type AddressedPlace } from './access.ts';
import { arenaRegions } from './arena.ts';
import { Builder } from './builder.ts';
import { directParamTypes, type DirectCodePlan, type DirectParamForm } from './direct-abi.ts';
import type { DirectPlace } from './direct-place.ts';
import { lowerBlock } from './instructions.ts';
import {
    compositeLensLayout,
    layout,
    lensLayout,
    physicalFields,
    scalarKind,
    scalarRead,
    scalarType,
    tableIndex,
    unit,
    unsupported,
    type WasmLowering,
} from './module.ts';
import { lowerNative } from './natives.ts';
import { bind, bindLowered, endpoint } from './patterns.ts';
import {
    FunctionState,
    lensValue,
    pointerWord,
    readScalar,
    saveScalarPlace,
    materialize,
    scalarValue,
    type TailParameter,
} from './state.ts';
import { planForElement } from './storage.ts';
import { selfTailCalls } from './tail-calls.ts';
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
        lowerCode(low, c, constant, 'boxed');
        if (!constant) lowerCode(low, c, false, 'direct');
    }
}

type CodeVariant = 'boxed' | 'direct';

/** A constant's function only builds its value, so it leaves its own name to the reader. */
function lowerCode(
    low: WasmLowering,
    c: ConcreteCode,
    constant: boolean,
    variant: CodeVariant,
): void {
    const reader = low.codes.get(c.id)!,
        build = `${reader}_build`;
    if (constant) low.constants.push({ reader, build, pool: `${reader}_pool` });
    const plan = variant === 'direct' ? low.directPlans.get(c.id) : undefined;
    if (variant === 'direct' && !plan) return;
    let fn: WasmFunction;
    if (variant === 'direct') {
        const physicalTypes: ValueType[] = ['i32'];
        for (const form of plan!.params) physicalTypes.push(...directParamTypes(form));
        fn = func(`${reader}_direct`, physicalTypes.length, [plan!.result.type]);
        fn.params.forEach((p, n) => {
            p.type = physicalTypes[n]!;
        });
    } else fn = func(constant ? build : reader, c.parameters.length + 1);
    const f = new FunctionState(low, fn),
        { b } = f;
    low.module.functions.push(fn);
    const access = analyzeDirectAccess(low, c, variant);
    const { scalarPlaces } = access;
    const scalarPlaceLayouts = new Map(scalarPlaces);
    for (const [place, info] of access.addressedPlaces)
        if (info.kind === 'scalar') scalarPlaceLayouts.set(place, info.layout);
    f.scalarCandidates = scalarPlaces;
    f.scalarPlaceLayouts = scalarPlaceLayouts;
    f.scalarWrittenPlaces = access.scalarWrittenPlaces;
    f.scalarAcquires = access.scalarAcquires;
    f.scalarValueAcquires = access.scalarValueAcquires;
    f.directCalls = access.directCalls;
    f.directIndex = access.directIndex;
    f.directAcquires = access.directAcquires;
    f.elidedAcquires = access.elidedAcquires;
    f.unstablePlaces = access.unstablePlaces;
    f.inlineValues = access.inlineValues;
    f.deadSwaps = access.deadSwaps;
    f.regions = arenaRegions(low, c, scalarPlaces);
    createStableCells(f, access.addressedPlaces);
    const selfCalls = selfTailCalls(low, c),
        loops = selfCalls.size > 0;
    const skipped = new Set<string>(access.skipDefinitions);
    for (const call of selfCalls) for (const id of skippedTailCallees(c, call)) skipped.add(id);
    if (skipped.size) f.skipInstructions = skipped;
    if (variant === 'direct') {
        if (loops) {
            // Direct parameters stay in the physical parameter locals; each pass rebinds tokens
            // from them and a self tail call updates those locals in place.
        } else bindDirectParameters(f, c, plan!, fn.params);
        bindCaptures(f, c);
        const result = b.local(plan!.result.type);
        const body = loops
            ? [tailLoopDirect(f, c, selfCalls, result, plan!, fn.params)]
            : b.into(() => {
                  const got = lowerBlock(f, c.body);
                  if (!c.body.diverges)
                      b.emit(
                          set(
                              result,
                              plan!.result.kind === 'scalar'
                                  ? readScalar(f, got, 'function result')
                                  : pointerWord(f, got, 'function result'),
                          ),
                      );
              });
        b.emit({ op: 'block', args: [], immediate: 'exit', then: body });
        b.emit(get(result));
        return;
    }
    let tailParameters: TailParameter[] | undefined;
    if (loops) tailParameters = prepareTailParameters(f, c);
    else bindParameters(f, c);
    bindCaptures(f, c);
    const result = b.local();
    // A scalar self-tail loop keeps its outgoing value in a typed local and boxes it once after
    // the loop, so the repeated loop body contains no allocator call.
    const scalarResult =
        tailParameters !== undefined && scalarKind(low, c.body.layout)
            ? b.local(scalarType(low, c.body.layout))
            : undefined;
    const body =
        tailParameters === undefined
            ? b.into(() => {
                  const value = pointerWord(f, lowerBlock(f, c.body), 'function result');
                  b.emit(set(result, value));
              })
            : [tailLoop(f, c, selfCalls, result, scalarResult, tailParameters)];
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

/** Allocates one stable cell per addressed local place before the body runs. */
function createStableCells(f: FunctionState, places: ReadonlyMap<string, AddressedPlace>): void {
    const { low, b } = f;
    for (const [place, info] of places) {
        if (info.kind === 'scalar') {
            const address = b.local();
            b.emit(set(address, call('allocate', i32(8))));
            const access = scalarAccessOf(layout(low, info.layout));
            if (!access) return unsupported(`Stable cell layout ${info.layout} is not scalar`);
            const field = inlineField(access, 0);
            const zero = access.type === 'i64' ? i64(0n) : access.type === 'f64' ? f64(0) : i32(0);
            b.emit(ins(access.storeOp, [get(address), zero], 0));
            const token: DirectPlace = {
                layout: info.layout,
                base: {
                    kind: 'scalar-storage',
                    layout: info.layout,
                    address: get(address),
                    field,
                },
                path: [],
            };
            f.stableCells.set(place, {
                layout: info.layout,
                kind: 'scalar',
                address,
                place: token,
            });
        } else {
            const address = b.local();
            b.emit(set(address, call('allocate', i32(8))));
            b.emit(store(get(address), unit));
            const token: DirectPlace = {
                layout: info.layout,
                base: { kind: 'word-slot', layout: info.layout, address: get(address) },
                path: [],
            };
            f.stableCells.set(place, {
                layout: info.layout,
                kind: 'aggregate',
                address,
                place: token,
            });
        }
    }
}

/**
 * Binds the direct variant's physical parameter locals into the same place/value state the boxed
 * body uses. Scalar values stay raw locals, borrowed pointers become boxed-place tokens, mutable
 * destinations become storage tokens, and anything not directly representable keeps the boxed
 * parameter binding. Called again for each pass of a direct self-tail loop.
 */
function bindDirectParameters(
    f: FunctionState,
    c: ConcreteCode,
    plan: DirectCodePlan,
    params: readonly { readonly name: string }[],
): void {
    const { low } = f;
    const { borrowed } = low.abis.get(c.abi)!;
    let cursor = 1;
    c.parameters.forEach((p, n) => {
        const form = plan.params[n]!;
        const types = directParamTypes(form);
        const locals = params.slice(cursor, cursor + types.length).map((one) => one.name);
        if (locals.length !== types.length) unsupported('Direct parameter locals are missing');
        cursor += types.length;
        bindDirectParameter(f, p, form, locals, borrowed?.includes(n));
    });
}

function bindDirectParameter(
    f: FunctionState,
    p: ConcreteCode['parameters'][number],
    form: DirectParamForm,
    locals: readonly string[],
    borrowed: boolean | undefined,
): void {
    const { low } = f;
    const local = locals[0]!;
    const root = p.lensPlace;
    if (form.kind === 'scalar') {
        const valueLayout = form.layout;
        const raw = get(local);
        if (
            p.pattern.kind === 'bind' &&
            p.pattern.slot.path.length === 0 &&
            f.scalarCandidates.has(p.pattern.slot.place)
        ) {
            const place = p.pattern.slot.place;
            f.scalarPlaces.set(place, {
                layout: valueLayout,
                type: form.type,
                local,
            });
            f.placeTypes.set(place, valueLayout);
            return;
        }
        bindLowered(f, p.pattern, scalarValue(valueLayout, form.type, raw), valueLayout);
        return;
    }
    if (form.kind === 'scalar-value') {
        if (!root) return unsupported('Scalar-value direct parameter has no lens place');
        f.scalarPlaces.set(root, {
            layout: form.valueLayout,
            type: form.type,
            local,
        });
        f.directPlaces.set(root, {
            layout: form.valueLayout,
            base: {
                kind: 'scalar-value',
                layout: form.valueLayout,
                value: get(local),
            },
            path: [],
        });
        f.placeTypes.set(root, form.valueLayout);
        return;
    }
    if (form.kind === 'scalar-storage') {
        if (!root) return unsupported('Scalar-storage direct parameter has no lens place');
        const access = scalarAccessOf(layout(low, form.valueLayout));
        if (!access) return unsupported('Scalar-storage direct parameter is not scalar');
        f.directPlaces.set(root, {
            layout: form.valueLayout,
            base: {
                kind: 'scalar-storage',
                layout: form.valueLayout,
                address: get(local),
                field: inlineField(access, 0),
                dynamic: get(locals[1]!),
            },
            path: [],
        });
        f.placeTypes.set(root, form.valueLayout);
        return;
    }
    if (form.kind === 'pointer') {
        if (form.lens) {
            if (!root) return unsupported('Pointer direct parameter has no lens place');
            const plan = planForElement(low, form.valueLayout);
            f.directPlaces.set(root, {
                layout: form.valueLayout,
                base:
                    plan?.kind === 'record'
                        ? {
                              kind: 'inline-element',
                              layout: form.valueLayout,
                              address: get(local),
                              plan,
                          }
                        : {
                              kind: 'boxed',
                              layout: form.valueLayout,
                              pointer: get(local),
                          },
                path: [],
            });
            f.placeTypes.set(root, form.valueLayout);
            return;
        }
        if (form.bindDirect && p.pattern.kind === 'bind' && p.pattern.slot.path.length === 0) {
            const place = p.pattern.slot.place;
            f.directPlaces.set(place, {
                layout: form.valueLayout,
                base: {
                    kind: 'boxed',
                    layout: form.valueLayout,
                    pointer: get(local),
                    ownedLocal: local,
                },
                path: [],
            });
            f.placeTypes.set(place, form.valueLayout);
            return;
        }
        bind(f, p.pattern, get(local), form.layout, borrowed);
        return;
    }
    if (form.kind === 'storage') {
        if (!root) return unsupported('Storage direct parameter has no lens place');
        const plan = planForElement(low, form.valueLayout);
        f.directPlaces.set(root, {
            layout: form.valueLayout,
            base:
                plan?.kind === 'record'
                    ? {
                          kind: 'inline-element',
                          layout: form.valueLayout,
                          address: get(local),
                          plan,
                      }
                    : {
                          kind: 'word-slot',
                          layout: form.valueLayout,
                          address: get(local),
                      },
            path: [],
        });
        f.placeTypes.set(root, form.valueLayout);
        return;
    }
    if (root) {
        const parameter = get(local);
        const lens = layout(low, p.layout).origin.kind === 'lens';
        const focused = endpoint(low, p.layout);
        f.places.set(
            root,
            lensValue(
                parameter,
                false,
                false,
                lens && compositeLensLayout(low, p.layout),
                lens && layout(low, focused).kind === 'record',
            ),
        );
        f.placeTypes.set(root, focused);
        return;
    }
    bind(f, p.pattern, get(local), p.layout, borrowed);
}

function tailLoopDirect(
    f: FunctionState,
    c: ConcreteCode,
    selfCalls: ReadonlySet<string>,
    result: string,
    plan: DirectCodePlan,
    params: readonly { readonly name: string; readonly type: ValueType }[],
): I {
    const { b } = f;
    const label = `tail${b.fn.locals.length}`;
    f.tail = {
        label,
        parameters: [],
        calls: selfCalls,
        direct: {
            plan,
            locals: params.map((p) => ({ name: p.name, type: p.type })),
        },
    };
    const body = b.into(() => {
        bindDirectParameters(f, c, plan, params);
        const got = lowerBlock(f, c.body);
        if (!c.body.diverges)
            b.emit(
                set(
                    result,
                    plan.result.kind === 'scalar'
                        ? readScalar(f, got, 'tail-loop result')
                        : pointerWord(f, got, 'tail-loop result'),
                ),
            );
        b.emit(ins('br', [], 'exit'));
    });
    return { op: 'loop', args: [], immediate: label, then: body };
}

function bindParameters(f: FunctionState, c: ConcreteCode): void {
    const { borrowed } = f.low.abis.get(c.abi)!;
    const { low } = f;
    c.parameters.forEach((p, n) => {
        const parameter = get(`p${n + 1}`);
        if (p.lensPlace) {
            const lens = layout(low, p.layout).origin.kind === 'lens';
            const focused = endpoint(low, p.layout);
            f.places.set(
                p.lensPlace,
                lensValue(
                    parameter,
                    false,
                    false,
                    lens && compositeLensLayout(low, p.layout),
                    lens && layout(low, focused).kind === 'record',
                ),
            );
            f.placeTypes.set(p.lensPlace, focused);
        } else bind(f, p.pattern, parameter, p.layout, borrowed?.includes(n));
    });
}

/** A captured lens is used as it is. Other captures are copied, since the closure may run again. */
function bindCaptures(f: FunctionState, c: ConcreteCode): void {
    const { low, b } = f;
    const fields = physicalFields(low, c.environment);
    c.captures.forEach(({ place, layout: captureLayout }, n) => {
        const field = fields[n];
        if (!field) unsupported(`Missing closure capture field ${n}`);
        const lens = lensLayout(low, captureLayout);
        if (lens) {
            const captured = b.save(loadField(field, get('p0')));
            const focused = endpoint(low, captureLayout);
            f.places.set(
                place,
                lensValue(
                    captured,
                    false,
                    false,
                    compositeLensLayout(low, captureLayout),
                    layout(low, focused).kind === 'record',
                ),
            );
            f.placeTypes.set(place, focused);
        } else if (f.scalarCandidates.has(place)) {
            const placeLayout = f.scalarCandidates.get(place)!;
            const raw =
                field.access === 'inline'
                    ? loadField(field, get('p0'))
                    : scalarRead(low, placeLayout, loadField(field, get('p0')));
            saveScalarPlace(f, place, placeLayout, raw);
        } else {
            // A scalar stored inline in the environment has no box to copy, so make one.
            const owned =
                field.access === 'inline'
                    ? materialize(
                          f,
                          scalarValue(captureLayout, field.type, loadField(field, get('p0'))),
                      ).pointer
                    : call(clone(low, captureLayout), b.save(loadField(field, get('p0'))));
            f.places.set(place, lensValue(b.own(owned), false, true));
            f.placeTypes.set(place, captureLayout);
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
    selfCalls: ReadonlySet<string>,
    result: string,
    scalarResult: string | undefined,
    parameters: TailParameter[],
): I {
    const { b } = f;
    const label = `tail${b.fn.locals.length}`;
    f.tail = { label, parameters, calls: selfCalls };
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
        if (i.op === 'scope' || i.op === 'loop') {
            if (i.op === 'loop' && i.each && loopSource(i.each) === id) count++;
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
    else if (w.kind === 'native') b.emit(lowerNative(low, b, w.definition, args, abi, w.display));
    else if (w.kind === 'dispose') {
        const owner = [...low.callables.values()].find((callable) => callable.dispose === w.id);
        const fields = owner ? physicalFields(low, owner.environment) : [];
        w.captures.forEach((id, n) => {
            const field = fields[n];
            if (!field) unsupported(`Missing dispose capture field ${n}`);
            if (field.access === 'inline') return;
            b.emit(drop(call(disposer(low, id), loadField(field, get('p0')))));
        });
        b.emit(unit);
    } else if (w.kind === 'adapt-lens-result')
        b.emit(call(low.wrappers.get(w.source)!, get('p0'), ...args));
    else if (w.kind === 'adapt-borrows') {
        const given = args.map((arg, n) =>
            w.shared.includes(n) ? call(clone(low, abi.arguments[n]!), arg) : arg,
        );
        const result = b.save(call(low.wrappers.get(w.source)!, get('p0'), ...given));
        w.dropped.forEach((n) => b.emit(drop(call(disposer(low, abi.arguments[n]!), args[n]!))));
        b.emit(result);
    } else if (w.kind === 'host') {
        if (!low.options.boundary) unsupported('Hosted platform operations');
        b.emit(lowerHostWrapper(low, b, w, abi, args));
    } else unsupported('Hosted platform operations');
}
