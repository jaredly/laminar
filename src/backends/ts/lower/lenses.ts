import { reportingDescriptor } from '@/src/reporting.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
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
import type { FunctionState } from './function.ts';
import { fail } from './module.ts';
import {
    closeFn,
    declareCell,
    materialize,
    pathOf,
    slot,
    storedArgument,
    storedLens,
    wrap,
    writeFocus,
} from './places.ts';

const q = JSON.stringify;

export function lowerMove(b: BlockState, i: Of<'move'>): Outcome {
    const { f } = b;
    const { js, options, cast, annotation, type, flow } = f.m;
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
    const symbolic = f.symbolicPlaces.get(place);
    if (symbolic?.kind === 'focus') {
        const root = f.name(place),
            path = pathOf(f, i.slot),
            at = q(path);
        b.emit(
            `const ${f.spelling(i.out.id)}${annotation(type(t.value))}=${cast(`rt.getPath(${root},${at})`, type(t.value))};${writeFocus(f, symbolic, path, 'EMPTY')}`,
        );
        return done;
    }
    declareCell(f, place);
    if (!options.debug && !path.length && f.plan.directLensParameters.has(place))
        return { kind: 'value', value: runtimeCall('move', [f.reference(place)]) };
    return opaque(
        path.length || f.lensPlaces.has(place)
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
    const { js, options, cast, type, typeArgs } = f.m;
    const { place, path } = i.slot;
    const t = i.out.type;
    if (t.tag !== 'plain') return fail('Scalar read type');
    const lens = f.lensPlaces.has(place),
        cell = f.plan.cells.has(place);
    if (i.op === 'copy-read' && lens) return copyThroughLens(b, i, t.value);
    if (i.op === 'scalar-read' && !options.debug && !path.length && !lens && !cell) {
        f.recipes.set(i.out.id, f.reference(place));
        return done;
    }
    if (cell) declareCell(f, place);
    const base: Expression = lens
        ? { kind: 'opaque', source: `(${cast(f.name(place), 'Lens<unknown,unknown>')}).peek()` }
        : f.reference(place);
    const at = pathOf(f, i.slot);
    const items = at.map((value) => ({ kind: 'literal' as const, value }));
    const read = {
        kind: 'value' as const,
        value: runtimeCall(
            'scalarRead',
            path.length ? [base, { kind: 'array', items }] : [base],
            js ? undefined : [type(t.value)],
        ),
        source: `rt.scalarRead${typeArgs([type(t.value)])}(${printExpression(base)}${path.length ? ',' + q(at) : ''})`,
    };
    // A shared read of a plain value is an alias. The value is immutable and
    // cannot be written through, so a copy is unobservable; only an owned
    // read (an explicit `dup`/`!`) materializes independent storage.
    return i.op === 'copy-read' && t.mode !== 'shared'
        ? { ...read, value: runtimeCall('copy', [read.value]), source: `rt.copy(${read.source})` }
        : read;
}

function copyThroughLens(
    b: BlockState,
    i: Of<'copy-read' | 'scalar-read'>,
    t: SemanticType,
): Outcome {
    const { f } = b;
    const { options, cast, type } = f.m;
    // An opaque incoming lens may observe replace even when the
    // preparation is identity-shaped. Keep its ABI preparation;
    // the borrowed adapter owns no parent completion.
    const adapter = f.spelling(`${i.out.id}/copy-view`);
    b.emit(`const ${adapter}=${slot(f, i.slot, t)};`);
    if (!f.plan.reading.places.has(i.slot.place))
        b.emit(
            `${adapter}.replace(${cast(materialize(`(${cast(adapter + '.peek()', type(t))})`, t), type(t), true)}${storedArgument(f.m, 'updated', t)});`,
        );
    const copy = `rt.copy(rt.read(${adapter}))`;
    if (!options.debug) return opaque(copy);
    b.emit(`const ${f.name(i.out.id)}=${copy};rt.read(${adapter});`);
    return done;
}

export function lowerAcquire(f: FunctionState, i: Of<'acquire'>): Outcome {
    const { vectorAccess, instructionFacts, cast, type, typeArgs, flow } = f.m;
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
    const facts = instructionFacts.get(i);
    const ownership = facts?.ownership;
    const symbolic = symbolicPlaces.get(place);
    if (symbolic?.kind === 'aggregate' && !path.length) {
        symbolicValues.set(i.out.id, { ...symbolic, borrowed: true, ownership });
        recipes.set(i.out.id, {
            kind: 'opaque',
            source: `rt.borrow${typeArgs([type(t.read), type(t.write)])}(${f.name(place)},[])`,
        });
        return done;
    }
    const root = { kind: 'root' as const, root: place, path: pathOf(f, i.slot), read: t.read };
    symbolicValues.set(i.out.id, { ...root, ownership });
    if (plan.directSwaps.has(i.out.id)) return done;
    const lens = slot(f, i.slot, t.read, t.write);
    const matchedOnce =
        symbolic?.kind === 'focus' &&
        plan.focusedValues.has(i.out.id) &&
        plan.valueUses.get(i.out.id) === 1 &&
        facts?.completion === 'empty';
    if (!matchedOnce) return opaque(lens);
    recipes.set(i.out.id, { kind: 'opaque', source: `(${cast(lens, flow(t))})` });
    return done;
}

export function lowerLensConstruct(
    f: FunctionState,
    i: Of<'lens-construct' | 'lens-variant'>,
): Outcome {
    const { asConst, descriptors, symbolicViews, instructionFacts, cast, flow } = f.m;
    const t = i.out.type;
    const descriptor = reportingDescriptor(t.tag === 'flow' ? t.read : t.value, descriptors);
    const lens = `rt.constructorLens(${q(i.name)},[${i.items.map((v) => f.name(v))}]${asConst},${q(descriptor)})`;
    if (!symbolicViews) return opaque(lens);
    const ownership = instructionFacts.get(i)?.ownership;
    f.symbolicValues.set(i.out.id, {
        kind: 'aggregate',
        tag: i.name,
        items: i.items,
        children: i.items.map(
            (id) => f.symbolicValues.get(id) ?? { kind: 'runtime', value: f.name(id), ownership },
        ),
        ownership,
    });
    // Creating the aggregate adapter has no reads or effects. Its
    // children are already evaluated immutable lens references;
    // defer this public ABI wrapper until it is actually consumed.
    f.recipes.set(i.out.id, { kind: 'opaque', source: `(${cast(lens, flow(t))})` });
    return done;
}

export function lowerLensTuple(f: FunctionState, i: Of<'lens-tuple'>): Outcome {
    const lens = `rt.tupleLens([${i.items.map((v) => f.name(v))}]${f.m.asConst})`;
    if (!f.m.symbolicViews) return opaque(lens);
    f.symbolicValues.set(i.out.id, {
        kind: 'aggregate',
        items: i.items,
        children: i.items.map(
            (id) => f.symbolicValues.get(id) ?? { kind: 'runtime', value: f.name(id) },
        ),
        ownership: f.m.instructionFacts.get(i)?.ownership,
    });
    f.recipes.set(i.out.id, { kind: 'opaque', source: lens });
    return done;
}

export function lowerGive(f: FunctionState, i: Of<'give'>): Outcome {
    const { m, symbolicLoans, symbolicValues } = f;
    if ('place' in i.from)
        return opaque(m.cast(`ownedState.give(${q(i.from.place)})`, m.flow(i.out.type)));
    const { loan } = i.from;
    const symbolic = symbolicValues.get(loan);
    if (symbolic) symbolicValues.set(i.out.id, symbolic);
    const view = symbolicLoans.get(loan);
    if (!view) return opaque(f.name(loan));
    const lens = slot(f, { place: view.place, path: [] }, view.read, view.write);
    return opaque(`rt.scoped(${lens},${closeFn(m, view.close)})`);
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
    const written = f.plan.values.get(i.value);
    const stored = written?.tag === 'plain' ? storedArgument(f.m, 'complete', written.value) : '';
    const direct = f.plan.directSwaps.get(i.lens);
    if (direct) {
        writeDirectly(b, direct, i.value, stored);
        f.recipes.set(i.out.id, { kind: 'literal', value: null });
        return done;
    }
    const args = `${f.name(i.lens)},${f.name(i.value)}`;
    return opaque(
        cast(
            suspending ? `(yield* rt.swapAsync(${args}))` : `rt.swap(${args}${stored})`,
            flow(i.out.type),
        ),
    );
}

/** Writes a value to a slot without a lens on it. `stored` is its `storedArgument`. */
function writeDirectly(b: BlockState, to: SlotRef, value: string, stored: string): void {
    const { f } = b;
    const symbolic = f.symbolicPlaces.get(to.place);
    if (symbolic?.kind === 'focus') b.emit(writeFocus(f, symbolic, pathOf(f, to), f.name(value)));
    else if (f.lensPlaces.has(to.place)) {
        const source = `${storedLens(f, to.place)}.replace`;
        const callee = { kind: 'verbatim-literal' as const, source };
        const args = [f.reference(value)];
        if (stored) args.push({ kind: 'literal', value: 'complete' });
        b.push({ kind: 'expression', value: { kind: 'call', callee, args } });
    } else {
        f.locals.add(to.place);
        const target = f.reference(to.place);
        b.push({
            kind: 'expression',
            value: { kind: 'assign', target, value: f.reference(value) },
        });
    }
}
