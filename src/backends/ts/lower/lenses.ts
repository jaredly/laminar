import { reportingDescriptor } from '@/src/reporting.ts';
import type { SemanticFlow, SemanticType } from '@/src/frontend/elaborated.ts';
import type { SlotRef } from '@/src/typed-ir/typed-ir.ts';
import { printExpression, type Expression } from '../syntax.ts';
import {
    blockText,
    callbackExit,
    done,
    opaque,
    type BlockState,
    type LowerBlock,
    type Of,
    type Outcome,
} from './block.ts';
import type { SymbolicView } from '../views.ts';
import type { FunctionState } from './function.ts';
import { fail } from './module.ts';
import {
    closeFn,
    declareCell,
    finishView,
    focusField,
    member,
    focusLens,
    passedOn,
    pathOf,
    pointer,
    slot,
    storedLens,
    wrap,
} from './places.ts';

const q = JSON.stringify;

export function lowerMove(b: BlockState, i: Of<'move'>): Outcome {
    const { f } = b;
    const { js, options, cast, type, flow } = f.m;
    const { place, path } = i.slot;
    if (f.plan.terminalMoves.has(i)) {
        // Injection lowers to a callback. TypeScript cannot carry an outer
        // local's definite-value narrowing into that callback; the verified
        // terminal move still guarantees that its slot is full.
        const narrowed = !js && f.typedPlaces.has(place) && f.plan.injects;
        f.recipes.set(
            i.out.id,
            narrowed
                ? { kind: 'opaque', source: `(${cast(f.name(place), flow(i.out.type))})` }
                : f.reference(place),
        );
        return done;
    }
    const t = i.out.type;
    if (t.tag !== 'plain') return fail('Lens move');
    declareCell(f, place);
    if (!options.debug && !path.length && f.plan.directLensParameters.has(place))
        return { kind: 'value', value: runtimeCall('move', [f.reference(place)]) };
    return opaque(
        path.length || f.lensPlaces.has(place) || f.symbolicPlaces.has(place)
            ? `rt.move(${slot(f, i.slot, t.value)})`
            : `(()=>{const value=${cast(f.name(place), type(t.value))};${options.debug ? `rt.restored(value);` : ''}${f.name(place)}=EMPTY;return value;})()`,
    );
}

function runtimeCall(name: string, args: Expression[], types?: string[]): Expression {
    return {
        kind: 'call',
        callee: { kind: 'verbatim-literal', source: `rt.${name}` },
        types,
        args,
    };
}

export function lowerRead(b: BlockState, i: Of<'copy-read' | 'scalar-read'>): Outcome {
    const { f } = b;
    const { options, cast } = f.m;
    const { place, path } = i.slot;
    const t = i.out.type;
    if (t.tag !== 'plain') return fail('Scalar read type');
    const symbolic = f.symbolicPlaces.get(place);
    if (symbolic?.kind === 'focus') return readFocus(f, symbolic, i, t);
    const lens = f.lensPlaces.has(place),
        cell = f.plan.cells.has(place);
    if (i.op === 'scalar-read' && !options.debug && !path.length && !lens && !cell) {
        f.recipes.set(i.out.id, f.reference(place));
        return done;
    }
    // What a lens is of may be written later, so a copy through one is always made.
    if (i.op === 'copy-read' && lens && !path.length)
        return opaque(`rt.copy(rt.read(${slot(f, i.slot, t.value)}))`);
    if (cell) declareCell(f, place);
    const base: Expression = lens
        ? { kind: 'opaque', source: `(${cast(f.name(place), 'Lens<unknown,unknown>')}).peek()` }
        : f.reference(place);
    // A shared read of a plain value is an alias. The value is immutable and
    // cannot be written through, so a copy is unobservable; only an owned
    // read (an explicit `dup`/`!`) materializes independent storage.
    const copied = i.op === 'copy-read' && (lens || t.mode !== 'shared');
    return readAt(f, base, pathOf(f, i.slot), t.value, copied);
}

/** Reads `at` in the value of `base`. */
function readAt(
    f: FunctionState,
    base: Expression,
    at: readonly (string | number)[],
    t: SemanticType,
    copied: boolean,
): Outcome {
    const { js, type, typeArgs } = f.m;
    const items = at.map((value) => ({ kind: 'literal' as const, value }));
    const read = {
        kind: 'value' as const,
        value: runtimeCall(
            'scalarRead',
            at.length ? [base, { kind: 'array', items }] : [base],
            js ? undefined : [type(t)],
        ),
        source: `rt.scalarRead${typeArgs([type(t)])}(${printExpression(base)}${at.length ? ',' + q(at) : ''})`,
    };
    return copied
        ? { ...read, value: runtimeCall('copy', [read.value]), source: `rt.copy(${read.source})` }
        : read;
}

/** Reads what a name of a borrowed match is of. */
function readFocus(
    f: FunctionState,
    focus: Extract<SymbolicView, { kind: 'focus' }>,
    i: Of<'copy-read' | 'scalar-read'>,
    { value, mode }: Extract<SemanticFlow, { tag: 'plain' }>,
): Outcome {
    // Only a part of a shared value stays as it is. What a parameter lends may be written later.
    const alias = mode === 'shared' && f.unit.shared?.includes(i.slot.place);
    const copied = i.op === 'copy-read' && !alias;
    const found = focusField(focus, pathOf(f, i.slot));
    if (!found || 'lens' in found.field)
        return readAt(
            f,
            { kind: 'opaque', source: `(${slot(f, i.slot, value)}).peek()` },
            [],
            value,
            copied,
        );
    const { object, key } = found.field;
    const base = { kind: 'verbatim-literal' as const, source: member(object, [key]) };
    return readAt(f, base, found.rest, value, copied);
}

export function lowerAcquire(b: BlockState, i: Of<'acquire'>): Outcome {
    const { f } = b;
    const { vectorAccess, instructionFacts, options, cast, flow } = f.m;
    const { plan, recipes, symbolicPlaces, symbolicValues } = f;
    const { place, path } = i.slot;
    const t = i.out.type;
    if (t.tag !== 'flow') return fail('Acquire type');
    // Phase 4: a proven call argument passes the caller's own lens handle
    // directly. No adapter (and so no prepare or finish) is created.
    if (vectorAccess?.transparentAcquire(i.out.id)) {
        recipes.set(i.out.id, {
            kind: 'opaque',
            source: plan.directLensParameters.has(place)
                ? f.name(place)
                : cast(f.name(place), 'Lens<unknown,unknown>'),
        });
        return done;
    }
    const symbolic = symbolicPlaces.get(place);
    if (symbolic?.kind === 'aggregate' && !path.length) {
        symbolicValues.set(i.out.id, symbolic);
        recipes.set(i.out.id, f.reference(place));
        return done;
    }
    symbolicValues.set(i.out.id, {
        kind: 'root',
        root: place,
        path: pathOf(f, i.slot),
        read: t.read,
    });
    if (plan.directSwaps.has(i.out.id)) return done;
    const lens = slot(f, i.slot, t.read, t.write);
    const matchedOnce =
        symbolic?.kind === 'focus' &&
        !options.debug &&
        plan.focusedValues.has(i.out.id) &&
        plan.valueUses.get(i.out.id) === 1 &&
        instructionFacts.get(i)?.completion === 'empty';
    if (!matchedOnce) {
        if (path.length) {
            b.waiting.set(i.out.id, { after: [], out: i.out, value: opaque(lens) });
            return done;
        }
        if (plan.directLensParameters.has(place) && lens === f.name(place)) {
            recipes.set(i.out.id, f.reference(place));
            return done;
        }
        return opaque(lens);
    }
    recipes.set(i.out.id, { kind: 'opaque', source: `(${cast(lens, flow(t))})` });
    return done;
}

/** The lenses an aggregate is made of. Where it is finished, it finishes them all. */
function partNames(f: FunctionState, i: Of<'lens-construct' | 'lens-variant' | 'lens-tuple'>) {
    const ends = f.plan.endings.of.get(i.out.id) === 'ends';
    return i.items.map((v) => (ends ? passedOn(f, v) : f.name(v)));
}

export function lowerLensConstruct(
    f: FunctionState,
    i: Of<'lens-construct' | 'lens-variant'>,
): Outcome {
    const { asConst, descriptors, symbolicViews, cast, flow } = f.m;
    const t = i.out.type;
    const descriptor = reportingDescriptor(t.tag === 'flow' ? t.read : t.value, descriptors);
    const lens = `rt.constructorLens(${q(i.name)},[${partNames(f, i)}]${asConst},${q(descriptor)})`;
    if (!symbolicViews) return opaque(lens);
    f.symbolicValues.set(i.out.id, { kind: 'aggregate', tag: i.name, items: i.items });
    // Creating the aggregate adapter has no reads or effects. Its
    // children are already evaluated immutable lens references;
    // defer this public ABI wrapper until it is actually consumed.
    f.recipes.set(i.out.id, { kind: 'opaque', source: `(${cast(lens, flow(t))})` });
    return done;
}

export function lowerLensTuple(f: FunctionState, i: Of<'lens-tuple'>): Outcome {
    const lens = `rt.tupleLens([${partNames(f, i)}]${f.m.asConst})`;
    if (!f.m.symbolicViews) return opaque(lens);
    f.symbolicValues.set(i.out.id, { kind: 'aggregate', items: i.items });
    f.recipes.set(i.out.id, { kind: 'opaque', source: lens });
    return done;
}

export function lowerGive(f: FunctionState, i: Of<'give'>): Outcome {
    const { m, symbolicValues } = f;
    if ('place' in i.from)
        return opaque(m.cast(`ownedState.give(${q(i.from.place)})`, m.flow(i.out.type)));
    const { loan } = i.from;
    const symbolic = symbolicValues.get(loan);
    if (symbolic) symbolicValues.set(i.out.id, symbolic);
    const pointing = f.pointingLoans.get(loan);
    if (!pointing) return opaque(f.name(loan));
    const { place, close } = pointing;
    const t = i.out.type;
    if (t.tag !== 'flow') return fail('give type');
    const lens = slot(f, { place, path: [] }, t.read, t.write);
    // The taker finishes it, and that ends what the arm matched only if the arm would have.
    if (!close) return opaque(f.plan.endings.of.get(loan) === 'none' ? lens : `rt.lent(${lens})`);
    return opaque(`rt.scoped(rt.lent(${lens}),${closeFn(m, close)})`);
}

export function lowerAsLens(f: FunctionState, i: Of<'aslens'>, lowerBlock: LowerBlock): Outcome {
    const { m } = f;
    const t = i.out.type;
    if (t.tag !== 'flow') return fail('aslens type');
    f.locals.add(i.backing);
    f.placeTypes.set(i.backing, t.read);
    const store = `${f.name(i.backing)}=${f.name(i.initial)};`;
    const lens = slot(f, { place: i.backing, path: [] }, t.read, t.write);
    const cleanup = wrap(m, blockText(lowerBlock(f, i.cleanup, callbackExit)));
    const close = m.options.debug ? `rt.dispose(${cleanup});` : `${cleanup};`;
    return opaque(wrap(m, `${store}return rt.scoped(${lens},${closeFn(m, close)});`));
}

export function lowerSwap(b: BlockState, i: Of<'swap'>): Outcome {
    const { f } = b;
    const { suspending, cast, flow } = f.m;
    const direct = f.plan.directSwaps.get(i.lens);
    if (direct) {
        writeDirectly(b, direct, i.value);
        f.recipes.set(i.out.id, { kind: 'literal', value: null });
        return done;
    }
    const args = `(${f.name(i.lens)},${f.name(i.value)})`;
    const swap = !finishView(f, i.lens)
        ? `rt.exchange${args}`
        : suspending
          ? `(yield* rt.swapAsync${args})`
          : `rt.swap${args}`;
    return opaque(cast(swap, flow(i.out.type)));
}

/** Writes a value to a slot without a lens on it. */
function writeDirectly(b: BlockState, to: SlotRef, value: string): void {
    const { f } = b;
    const symbolic = f.symbolicPlaces.get(to.place);
    if (symbolic?.kind === 'focus') {
        b.emit(`(${focusLens(f, symbolic, pathOf(f, to))}).replace(${f.name(value)});`);
    } else if (to.path.length) {
        const path = pathOf(f, to);
        declareCell(f, to.place);
        const target = f.lensPlaces.has(to.place)
            ? `rt.part(${storedLens(f, to.place)},${q(path)})`
            : pointer(f, to.place, path);
        b.emit(`${target}.replace(${f.name(value)});`);
    } else if (f.lensPlaces.has(to.place)) {
        const source = `${storedLens(f, to.place)}.replace`;
        const callee = { kind: 'verbatim-literal' as const, source };
        b.push({ kind: 'expression', value: { kind: 'call', callee, args: [f.reference(value)] } });
    } else {
        f.locals.add(to.place);
        const target = f.reference(to.place);
        b.push({
            kind: 'expression',
            value: { kind: 'assign', target, value: f.reference(value) },
        });
    }
}
