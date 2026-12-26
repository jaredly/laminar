import type { Expr } from '@/src/backend/imperative/code.ts';
import { fieldLayout } from '@/src/backend/lens-focus.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import type { Data, Leaf } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { snapshot } from './copies.ts';
import { unsupported } from './layouts.ts';
import { copied, settle } from './projections.ts';
import { defer, fresh, newBox, nothing, type FunctionState, type Of } from './state.ts';
import { read } from './storage.ts';

/** What a focus arm borrows at one position, and what ending the focus leaves there. */
type Opened = {
    view: Data;
    /** The position's new value, in the layout `to`, from the view's final contents. */
    close: (view: Data, to: string, body: Statement[]) => Data;
};
type ConstructorPattern = Extract<IRPattern, { kind: 'constructor' }>;

/**
 * Lend a focus arm its view. Ending the arm's loan on it puts the owner back and
 * ends the owner's lens.
 */
export function enterFocus(
    f: FunctionState,
    /** The owner's lens. */
    value: string,
    arm: Of<'case-focus'>['cases'][number],
    subject: Data,
    body: Statement[],
): void {
    const { low, storage } = f;
    const { endpoint } = low.layouts;
    const owner = f.lenses.get(value)!,
        lensLayout = f.outputLayouts.get(value)!;
    const from = endpoint(lensLayout, 'read'),
        to = endpoint(lensLayout, 'replacement');
    const held = storage.get(owner.view),
        inPlace = arm.form === 'in-place';
    // The match already has the owner's header; a rebuild opens all of that copy.
    const matched =
        !Array.isArray(held) && !held.scattered && !Array.isArray(subject) ? subject : undefined;
    const opened = open(
        f,
        arm.pattern,
        !inPlace && matched ? matched : held,
        from,
        body,
        inPlace,
        matched,
    );
    const view = storage.own(opened.view);
    f.places.set(arm.place, view);
    // What the owner holds was never taken out of it, so there is nothing to put back.
    if (owner.readOnly) {
        f.loans.set(arm.loan, {
            view,
            readOnly: true,
            finish: (output) => {
                storage.put(view, nothing(low));
                owner.finish(output);
            },
        });
        return;
    }
    // A write into an in-place view reaches the owner's storage where it happens.
    if (inPlace && !Array.isArray(view)) f.inPlaceCells.add(view.cell);
    f.loans.set(arm.loan, {
        view,
        finish: (output) => {
            storage.put(owner.view, opened.close(storage.get(view), to, output));
            // The view is gone with the focus, so no join has to carry it.
            storage.put(view, nothing(low));
            owner.finish(output);
        },
    });
}

/**
 * Open the value `data`, of layout `from`, along a focus pattern. In place, the
 * view is `data`'s own storage, and closing answers `data` itself unless some
 * changed part has no address, so an untouched owner is never written. Otherwise
 * the view is a copy, and closing builds the new value. `matched` is a copy of
 * `data` the match already made, good for finding its box.
 */
function open(
    f: FunctionState,
    p: IRPattern,
    data: Data,
    from: string,
    body: Statement[],
    inPlace: boolean,
    matched?: Leaf,
): Opened {
    const held = (): Data => (inPlace ? data : copied(f, data, body));
    if (p.kind === 'drop') {
        return {
            view: held(),
            close: (view, _, output) => (inPlace ? settle(f, data, view, output) : view),
        };
    }
    // What matched a literal is not part of the view, and goes back as it was.
    if (p.kind === 'literal' || (p.kind === 'tuple' && !p.items.length)) {
        const kept = held();
        return { view: nothing(f.low), close: () => kept };
    }
    if (p.kind === 'tuple') return openTuple(f, p.items, data, from, body, inPlace);
    if (p.kind !== 'constructor') return unsupported('Unknown focus pattern');
    if (!Array.isArray(data) && data.scattered) return openScattered(f, p, data, from, body);
    return openConstructor(f, p, data, from, body, inPlace, matched);
}

function openTuple(
    f: FunctionState,
    patterns: IRPattern[],
    data: Data,
    from: string,
    body: Statement[],
    inPlace: boolean,
): Opened {
    const { storage } = f;
    const { layout } = f.low.layouts;
    const parts = storage.parts(data);
    const items = patterns.map((q, n) =>
        open(f, q, parts[n]!, fieldLayout(layout, from, n), body, inPlace),
    );
    return {
        view: items.map((o) => o.view),
        close: (view, to, output) => {
            const views = storage.parts(view);
            const closed = items.map((o, n) =>
                o.close(views[n]!, fieldLayout(layout, to, n), output),
            );
            return inPlace && closed.every((c, n) => c === parts[n]) ? data : closed;
        },
    };
}

function openConstructor(
    f: FunctionState,
    p: ConstructorPattern,
    data: Data,
    from: string,
    body: Statement[],
    inPlace: boolean,
    matched: Leaf | undefined,
): Opened {
    const { storage } = f;
    const { layout, tagOf, variant } = f.low.layouts;
    const contents = openPayload(f, p, data, from, body, inPlace, matched);
    const held = variant(from, tagOf(from, p.name)).layout;
    const parts: Data[] =
        p.items.length === 1 ? [contents] : p.items.length ? storage.parts(contents) : [];
    const items = p.items.map((q, k) =>
        open(
            f,
            q,
            parts[k]!,
            p.items.length === 1 ? held : fieldLayout(layout, held, k),
            body,
            inPlace,
        ),
    );
    return {
        view: viewOf(f, items),
        close: (view, to, output) => {
            const w = variant(to, tagOf(to, p.name));
            const views = items.length > 1 ? storage.parts(view) : [view];
            const closed = items.map((o, k) =>
                o.close(
                    views[k]!,
                    items.length === 1 ? w.layout : fieldLayout(layout, w.layout, k),
                    output,
                ),
            );
            if (inPlace && closed.every((c, k) => c === parts[k])) return data;
            return rebuild(f, p.name, closed, to, output);
        },
    };
}

/** What the constructor of `data` holds. */
function openPayload(
    f: FunctionState,
    p: ConstructorPattern,
    data: Data,
    from: string,
    body: Statement[],
    inPlace: boolean,
    matched: Leaf | undefined,
): Data {
    const { low } = f;
    const { tagOf, variant } = low.layouts;
    const { dot, go, payload, star, zero } = low.code;
    const n = tagOf(from, p.name),
        v = variant(from, n);
    const whole: Leaf =
        matched ??
        (!Array.isArray(data) && data.layout === from
            ? data
            : (snapshot(f, data, from, body) as Leaf));
    if (whole.constructed)
        return whole.constructed.name === p.name
            ? whole.constructed.payload
            : { expression: zero(v.layout), layout: v.layout };
    if (v.boxed && inPlace && p.items.length) {
        // The fields stay in the box and are read and written through it.
        const box = fresh(f);
        body.push(
            f.locals.declaration(
                box,
                goText`*${low.names.type(v.layout)}`,
                dot(read(low, whole, from), `v${n}`),
                { pure: true },
            ),
        );
        return { expression: go`(*${box})`, layout: v.layout, address: box, heap: true };
    }
    if (!v.boxed && inPlace && !Array.isArray(data) && data.address) {
        const place = dot(star(data.address), `v${n}`);
        return {
            expression: place,
            layout: v.layout,
            address: go`&${place}`,
            lvalue: place,
            ...(data.heap ? { heap: true } : {}),
        };
    }
    if (!p.items.length) return { expression: zero(v.layout), layout: v.layout };
    const value = () => payload(read(low, whole, from), from, n);
    return inPlace ? { expression: value(), layout: v.layout } : defer(f, v.layout, value, body);
}

/** The constructor `name` of the union `to` around the fields `closed`, as a new value. */
function rebuild(
    f: FunctionState,
    name: string,
    closed: Data[],
    to: string,
    output: Statement[],
): Data {
    const { low } = f;
    const { tagOf, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { go, zero } = low.code;
    const m = tagOf(to, name),
        w = variant(to, m);
    const made = snapshot(
        f,
        !closed.length
            ? { expression: zero(w.layout), layout: w.layout }
            : closed.length === 1
              ? closed[0]!
              : closed,
        w.layout,
        output,
    );
    return defer(
        f,
        to,
        (at) => {
            let contents: Expr = read(low, made, w.layout);
            if (w.boxed) contents = newBox(f, w.layout, contents, at);
            return go`${type(to)}{tag: ${tagValue(to, m)}, v${m}: ${contents}}`;
        },
        output,
    );
}

/**
 * A scattered lens already is a pointer to each field, so its view is those
 * pointers, and the lens itself is what the owner goes on holding.
 */
function openScattered(
    f: FunctionState,
    p: ConstructorPattern,
    data: Leaf,
    from: string,
    body: Statement[],
): Opened {
    const { low, storage } = f;
    const { layout, sumParts, tagOf, variant } = low.layouts;
    const { dot, star, zero } = low.code;
    const n = tagOf(from, p.name),
        held = variant(from, n).layout;
    const { lens, layout: lensLayout } = data.scattered!;
    const pointers = variantPointers(sumParts(lensLayout)!, n);
    const leaf = (q: (typeof pointers)[number]): Leaf => ({
        expression: star(dot(lens, q.name)),
        layout: q.layout,
        address: dot(lens, q.name),
        heap: true,
    });
    const contents: Data = !pointers.length
        ? { expression: zero(held), layout: held }
        : pointers[0]!.name.includes('_')
          ? pointers.map(leaf)
          : leaf(pointers[0]!);
    const parts: Data[] =
        p.items.length === 1 ? [contents] : p.items.length ? storage.parts(contents) : [];
    const layoutOf = (k: number) => (p.items.length === 1 ? held : fieldLayout(layout, held, k));
    // Each field is storage the lens points at, whatever the pattern does inside it.
    const items = p.items.map((q, k) => open(f, q, parts[k]!, layoutOf(k), body, true));
    return {
        view: viewOf(f, items),
        close: (view, _, output) => {
            const views = items.length > 1 ? storage.parts(view) : [view];
            items.forEach((o, k) => {
                const closed = o.close(views[k]!, layoutOf(k), output);
                // A part with no address of its own is made of parts that have one.
                if (closed !== parts[k]) settle(f, parts[k]!, closed, output);
            });
            return data;
        },
    };
}

/** The view of a constructor whose fields were opened as `items`. */
const viewOf = (f: FunctionState, items: Opened[]): Data =>
    items.length === 1 ? items[0]!.view : items.length ? items.map((o) => o.view) : nothing(f.low);
