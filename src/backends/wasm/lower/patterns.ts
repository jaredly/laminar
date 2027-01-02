import { concreteBlocks, type ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import {
    inlineField,
    loadField,
    projectionContext,
    scalarAccessOf,
    storeField,
    type InlineField,
} from '../layout.ts';
import { drop, op, store } from '../runtime.ts';
import { call, get, i32, iff, set, type Instruction as I } from '../syntax.ts';
import {
    children,
    headerField,
    layout,
    literal,
    literalScalar,
    physicalFields,
    physicalLayout,
    scalarKind,
    scalarRead,
    tableIndex,
    tag,
    text,
    unit,
    unsupported,
    variantLayout,
    type WasmLowering,
} from './module.ts';
import {
    lensValue,
    pointerWord,
    readScalar,
    saveScalarPlace,
    type FunctionState,
    type LoweredValue,
    type StableCell,
} from './state.ts';
import { disposer, equality } from './values.ts';

function storeStableRaw(f: FunctionState, cell: StableCell, raw: I): void {
    const scalar = scalarAccessOf(layout(f.low, cell.layout));
    if (!scalar) return unsupported('Stable scalar cell is not a scalar layout');
    f.b.emit(storeField(inlineField(scalar, 0), get(cell.address), raw));
}

function bindStablePointer(f: FunctionState, place: string, cell: StableCell, pointer: I): void {
    if (cell.kind === 'scalar') {
        storeStableRaw(f, cell, scalarRead(f.low, cell.layout, pointer));
    } else {
        f.b.emit(store(get(cell.address), pointer));
    }
    f.directPlaces.set(place, cell.place);
    f.placeTypes.set(place, cell.layout);
}

function bindStableValue(
    f: FunctionState,
    place: string,
    cell: StableCell,
    input: LoweredValue,
): void {
    if (cell.kind === 'scalar') {
        storeStableRaw(f, cell, readScalar(f, input, 'stable cell binding'));
    } else {
        f.b.emit(store(get(cell.address), pointerWord(f, input, 'stable cell binding')));
    }
    f.directPlaces.set(place, cell.place);
    f.placeTypes.set(place, cell.layout);
}

/**
 * Puts the parts of `input`, a value of layout `id`, in the places that a pattern names. Those
 * left unnamed are disposed, unless `input` is `borrowed`: then something else holds it.
 */
function bindInlineScalar(
    f: FunctionState,
    p: IRPattern,
    base: I,
    field: InlineField,
    borrowed: boolean,
): void {
    const { low, b } = f;
    if (p.kind === 'bind') {
        const stable = p.slot.path.length === 0 ? f.stableCells.get(p.slot.place) : undefined;
        if (stable && stable.kind === 'scalar') {
            storeStableRaw(f, stable, loadField(field, base));
            f.directPlaces.set(p.slot.place, stable.place);
            f.placeTypes.set(p.slot.place, stable.layout);
        } else if (p.slot.path.length === 0 && f.scalarCandidates.has(p.slot.place)) {
            const placeLayout = f.scalarCandidates.get(p.slot.place)!;
            saveScalarPlace(f, p.slot.place, placeLayout, loadField(field, base));
            f.placeTypes.set(p.slot.place, placeLayout);
        } else {
            const box = b.materializeScalar(
                loadField(field, base),
                field.type,
                tableIndex(low, disposer(low, field.layout)),
            );
            bind(f, p, box, field.layout, borrowed);
        }
    } else if (p.kind === 'others') bindInlineScalar(f, p.inner, base, field, borrowed);
    else if (p.kind !== 'drop' && p.kind !== 'literal') unsupported(`Pattern ${p.kind}`);
}

function bindFields(
    f: FunctionState,
    patterns: (IRPattern | undefined)[],
    base: I,
    id: string,
    borrowed: boolean,
): void {
    const { low } = f;
    const fields = physicalFields(low, id);
    const layouts = children(low, id);
    patterns.forEach((item, n) => {
        if (!item) return;
        const field = fields[n];
        if (!field) unsupported(`Missing physical field ${n} of ${id}`);
        if (field.access === 'inline') bindInlineScalar(f, item, base, field, borrowed);
        else bind(f, item, loadField(field, base), layouts[n]!, borrowed);
    });
}

export function bind(f: FunctionState, p: IRPattern, input: I, id: string, borrowed = false): void {
    const { low, b } = f;
    if (p.kind === 'bind') {
        const stable = p.slot.path.length === 0 ? f.stableCells.get(p.slot.place) : undefined;
        if (stable) {
            bindStablePointer(f, p.slot.place, stable, input);
        } else if (p.slot.path.length === 0 && f.scalarCandidates.has(p.slot.place)) {
            const placeLayout = f.scalarCandidates.get(p.slot.place)!;
            saveScalarPlace(f, p.slot.place, placeLayout, scalarRead(low, placeLayout, input));
            f.placeTypes.set(p.slot.place, placeLayout);
        } else {
            f.places.set(p.slot.place, lensValue(b.own(input), false, true));
            f.placeTypes.set(p.slot.place, id);
        }
    } else if (p.kind === 'tuple') bindFields(f, p.items, input, id, borrowed);
    else if (p.kind === 'constructor') {
        const v = variantLayout(low, id, p.name),
            payload = b.save(loadField(headerField(low, id, 1), input));
        if (p.items.length === 1) bind(f, p.items[0], payload, v, borrowed);
        else bindFields(f, p.items, payload, v, borrowed);
    } else if (p.kind === 'others') bind(f, p.inner, input, id, borrowed);
    else if (p.kind === 'drop') {
        if (!borrowed && !scalarKind(low, id)) b.emit(drop(call(disposer(low, id), input)));
    } else if (p.kind !== 'literal') unsupported(`Pattern ${p.kind}`);
}

/**
 * Puts the parts of a lowered value in the places a pattern names. A scalar place candidate takes
 * the raw scalar directly, so no box is built merely to read it back. Other patterns materialize
 * the value at this consuming edge as before.
 */
export function bindLowered(f: FunctionState, p: IRPattern, input: LoweredValue, id: string): void {
    if (p.kind === 'bind' && p.slot.path.length === 0) {
        const stable = f.stableCells.get(p.slot.place);
        if (stable) {
            bindStableValue(f, p.slot.place, stable, input);
            return;
        }
    }
    if (p.kind === 'bind' && p.slot.path.length === 0 && f.scalarCandidates.has(p.slot.place)) {
        const placeLayout = f.scalarCandidates.get(p.slot.place)!;
        saveScalarPlace(
            f,
            p.slot.place,
            placeLayout,
            readScalar(f, input, 'pattern input'),
            input.kind === 'scalar' ? input.box : undefined,
        );
        f.placeTypes.set(p.slot.place, placeLayout);
        return;
    }
    if (input.kind === 'inline') {
        if (p.kind === 'drop' || p.kind === 'literal') return;
        if (p.kind === 'tuple') {
            const layouts = children(f.low, id);
            p.items.forEach((item, n) => {
                const field = input.fields[n];
                if (!item) return;
                if (!field) unsupported('Inline tuple pattern is wider than its storage');
                bindLowered(f, item, field, layouts[n] ?? field.layout);
            });
            return;
        }
    }
    if (p.kind === 'literal') return;
    if (
        p.kind === 'drop' &&
        (scalarKind(f.low, id) || input.kind === 'scalar' || input.kind === 'unit')
    )
        return;
    bind(f, p, pointerWord(f, input, 'pattern input'), id);
}

/** Whether `input`, a value of layout `id`, matches a pattern, as an i32. */
export function condition(f: FunctionState, p: IRPattern, input: I, id: string): I {
    const { low, b } = f;
    if (p.kind === 'literal') {
        const v = typeof p.value === 'string' ? text(low, b, p.value) : literal(b, p.value);
        return call(equality(low, id), input, v);
    }
    if (p.kind === 'tuple') return allMatch(f, p.items, input, id);
    if (p.kind === 'constructor') {
        // Nested tests must be guarded by the tag, since the other case can have no payload.
        // The result is cleared first: a looped self tail call keeps the locals of its last pass.
        const out = b.local();
        b.emit(set(out, i32(0)));
        const side = b.into(() => {
            const v = variantLayout(low, id, p.name),
                payload = loadField(headerField(low, id, 1), input);
            const cond =
                p.items.length === 1
                    ? condition(f, p.items[0], payload, v)
                    : allMatch(f, p.items, payload, v);
            b.emit(set(out, cond));
        });
        b.emit(
            iff(
                op('i32.eq', loadField(headerField(low, id, 0), input), i32(tag(low, p.name))),
                side,
            ),
        );
        return get(out);
    }
    if (p.kind === 'others')
        return p.excluded.reduce(
            (a, n) =>
                op(
                    'i32.and',
                    op('i32.ne', loadField(headerField(low, id, 0), input), i32(tag(low, n))),
                    a,
                ),
            i32(1),
        );
    return i32(1);
}

function conditionInline(
    f: FunctionState,
    p: IRPattern,
    base: I,
    field: InlineField,
    id: string,
): I {
    if (p.kind === 'literal') {
        const literal = literalScalar(f.low, id, p.value);
        if (literal) return op(`${literal.type}.eq`, loadField(field, base), literal.value);
        return i32(0);
    }
    if (p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others') return i32(1);
    return i32(1);
}

/** Whether each field of `input`, a product of layout `id`, matches the pattern at its position. */
function allMatch(f: FunctionState, items: IRPattern[], input: I, id: string): I {
    const fields = physicalFields(f.low, id);
    const layouts = children(f.low, id);
    return items.reduce((a, p, n) => {
        const field = fields[n];
        if (!field) return i32(0);
        const cond =
            field.access === 'inline'
                ? conditionInline(f, p, input, field, layouts[n]!)
                : condition(f, p, loadField(field, input), layouts[n]!);
        return op('i32.and', a, cond);
    }, i32(1));
}

/** The layout of what a lens of layout `id` reads. Invents a `read:` layout if there is none. */
export function endpoint(low: WasmLowering, id: string): string {
    const l = layout(low, id),
        read = l.fields.find((f) => f.name === 'read'),
        tagged = l.fields.find((f) => f.kind === 'tag');
    if (tagged?.kind === 'tag') return tagged.layout;
    if (read && 'layout' in read && read.layout) return read.layout;
    const parts = l.fields
        .filter((f) => f.name.startsWith('item'))
        .map((f) => endpoint(low, (f as { layout: string }).layout));
    const existing = low.program.layouts.find(
        (l) =>
            l.kind === 'record' &&
            l.fields.length === parts.length &&
            l.fields.every((f, n) => f.kind === 'value' && f.layout === parts[n]),
    );
    if (existing) return existing.id;
    const name = `read:${id}`;
    low.layouts.set(name, {
        id: name,
        key: '[null,null,"data"]',
        origin: { kind: 'aggregate', items: parts },
        kind: parts.length ? 'record' : 'unit',
        fields: parts.map((layout, n) => ({
            kind: 'value',
            layout,
            name: `item${n}`,
        })),
    });
    return name;
}

/** The logical endpoint layout of the focused view that `focus` builds. */
export function focusLayout(low: WasmLowering, p: IRPattern, layoutId: string): string {
    if (p.kind === 'constructor') {
        const payload = variantLayout(low, layoutId, p.name);
        return p.items.length === 1 ? focusLayout(low, p.items[0]!, payload) : payload;
    }
    return layoutId;
}

/** The lens that a `case-focus` arm gives its body: a view of the parts of `lens` it borrows. */
export function focus(f: FunctionState, p: IRPattern, lens: I, layoutId: string): I {
    const { b, low } = f;
    if (p.kind === 'literal' || (p.kind === 'tuple' && !p.items.length)) return b.own(unit);
    if (p.kind === 'tuple') return focusItems(f, p.items, lens, layoutId);
    if (p.kind === 'constructor') {
        const payload = b.project(lens, 1, projectionContext(headerField(low, layoutId, 1)));
        const payloadLayout = variantLayout(low, layoutId, p.name);
        return p.items.length === 1
            ? focus(f, p.items[0], payload, payloadLayout)
            : focusItems(f, p.items, payload, payloadLayout);
    }
    return b.reborrow(lens);
}

function focusItems(f: FunctionState, items: IRPattern[], lens: I, layoutId: string): I {
    const { b, low } = f;
    const fields = physicalFields(low, layoutId);
    const parts = items.map((p, n) => {
        const field = fields[n];
        const context = field ? projectionContext(field) : 0;
        const next = field?.layout ?? layoutId;
        return focus(f, p, b.project(lens, n, context), next);
    });
    return partsLens(f, parts, layoutId);
}

const tupleLenses = new WeakMap<WasmLowering, boolean>();

/** Whether any code of the program can make a tuple lens, with `~(a, b)` or in a `case`. */
export function makesTupleLenses(low: WasmLowering): boolean {
    let found = tupleLenses.get(low);
    if (found === undefined) {
        const makes = (block: ConcreteBlock): boolean =>
            block.instructions.some(
                (i) =>
                    i.op === 'lens-tuple' || i.op === 'case-focus' || concreteBlocks(i).some(makes),
            );
        found = low.program.code.some((code) => makes(code.body));
        tupleLenses.set(low, found);
    }
    return found;
}

/** A lens made of the lenses `parts`, whose value is a tuple of layout `layoutId`. */
export function partsLens(f: FunctionState, parts: I[], layoutId: string): I {
    const { b } = f;
    const words = b.words(parts);
    return b.lens(1, words, parts.length, 0, tupleShape(f, layoutId, false));
}

/**
 * Where the parts of a tuple of layout `layoutId` are, for a tuple lens: see `locatePart` in the
 * runtime. With `nested`, each part that is itself a tuple has its shape too.
 */
export function tupleShape(f: FunctionState, layoutId: string, nested: boolean): I {
    const { b, low } = f;
    const record = layout(low, layoutId);
    // A callable or an environment is a record too, but no tuple lens holds one as its parts.
    const data = record.fields.every((field) => 'layout' in field && field.layout);
    if (record.kind !== 'record' || !data) return i32(0);
    const { size, fields } = physicalLayout(low, layoutId);
    const inner = nested
        ? children(low, layoutId).map((child) => tupleShape(f, child, true))
        : fields.map(() => i32(0));
    const plain =
        inner.every((shape) => shape.immediate === 0) &&
        fields.every((field, n) => field.access === 'reference' && field.offset === n * 4);
    if (plain) return i32(0);
    return b.words([
        i32(size),
        ...fields.flatMap((field, n) => [i32(projectionContext(field)), inner[n]!]),
    ]);
}
