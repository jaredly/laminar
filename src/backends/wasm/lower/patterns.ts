import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { drop, load, op } from '../runtime.ts';
import { call, get, i32, iff, set, type Instruction as I } from '../syntax.ts';
import {
    children,
    layout,
    literal,
    scalarKind,
    scalarRead,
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
} from './state.ts';
import { disposer, equality } from './values.ts';

/**
 * Puts the parts of `input`, a value of layout `id`, in the places that a pattern names. Those
 * left unnamed are disposed, unless `input` is `borrowed`: then something else holds it.
 */
export function bind(f: FunctionState, p: IRPattern, input: I, id: string, borrowed = false): void {
    const { low, b } = f;
    if (p.kind === 'bind') {
        if (p.slot.path.length === 0 && f.scalarCandidates.has(p.slot.place)) {
            const placeLayout = f.scalarCandidates.get(p.slot.place)!;
            saveScalarPlace(f, p.slot.place, placeLayout, scalarRead(low, placeLayout, input));
            f.placeTypes.set(p.slot.place, placeLayout);
        } else {
            f.places.set(p.slot.place, lensValue(b.own(input), false, true));
            f.placeTypes.set(p.slot.place, id);
        }
    } else if (p.kind === 'tuple')
        p.items.forEach((p, n) => bind(f, p, load(input, n * 4), children(low, id)[n], borrowed));
    else if (p.kind === 'constructor') {
        const v = variantLayout(low, id, p.name),
            payload = b.save(load(input, 4));
        if (p.items.length === 1) bind(f, p.items[0], payload, v, borrowed);
        else
            p.items.forEach((p, n) =>
                bind(f, p, load(payload, n * 4), children(low, v)[n], borrowed),
            );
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
                payload = load(input, 4);
            const cond =
                p.items.length === 1
                    ? condition(f, p.items[0], payload, v)
                    : allMatch(f, p.items, payload, v);
            b.emit(set(out, cond));
        });
        b.emit(iff(op('i32.eq', load(input), i32(tag(low, p.name))), side));
        return get(out);
    }
    if (p.kind === 'others')
        return p.excluded.reduce(
            (a, n) => op('i32.and', a, op('i32.ne', load(input), i32(tag(low, n)))),
            i32(1),
        );
    return i32(1);
}

/** Whether each field of `input`, a product of layout `id`, matches the pattern at its position. */
function allMatch(f: FunctionState, items: IRPattern[], input: I, id: string): I {
    return items.reduce(
        (a, p, n) => op('i32.and', a, condition(f, p, load(input, n * 4), children(f.low, id)[n])),
        i32(1),
    );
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
        fields: parts.map((layout, n) => ({ kind: 'value', layout, name: `item${n}` })),
    });
    return name;
}

/** The lens that a `case-focus` arm gives its body: a view of the parts of `lens` it borrows. */
export function focus(f: FunctionState, p: IRPattern, lens: I): I {
    const { b } = f;
    if (p.kind === 'literal' || (p.kind === 'tuple' && !p.items.length)) return b.own(unit);
    if (p.kind === 'tuple') return focusItems(f, p.items, lens);
    if (p.kind === 'constructor') {
        const payload = b.project(lens, 1);
        return p.items.length === 1
            ? focus(f, p.items[0], payload)
            : focusItems(f, p.items, payload);
    }
    return b.reborrow(lens);
}

function focusItems(f: FunctionState, items: IRPattern[], lens: I): I {
    const { b } = f;
    const parts = items.map((p, n) => focus(f, p, b.project(lens, n)));
    return b.lens(1, b.words(parts), items.length);
}
